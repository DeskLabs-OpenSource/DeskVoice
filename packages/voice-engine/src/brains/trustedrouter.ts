/**
 * Cérebro TrustedRouter: os modelos de texto da lista, com o preço da própria lista, um pedido com
 * saída em JSON e a conversa em streaming, com ferramentas (`chat`). A API segue a forma da OpenAI e a
 * lista de modelos segue a forma da do OpenRouter: este arquivo espelha `openrouter.ts`.
 *
 * Documentação oficial consultada em 2026-12-28:
 *   - https://trustedrouter.com/docs#openai-compatible-endpoints  (endereço base
 *     `https://api.trustedrouter.com/v1`, `Authorization: Bearer`; `POST /v1/chat/completions`;
 *     `GET /v1/key`: "200 with the key's details, 401 when the key is missing or invalid"; "Don't use GET
 *     /v1/models for this: the catalog is public and returns 200 whatever key you send". É a prova da
 *     chave. A lista não muda com a chave, então vai sem ela.)
 *   - https://trustedrouter.com/docs#usage-cost  ("For streaming chat, request
 *     stream_options.include_usage: true to receive the terminal usage chunk": aqui, ao contrário do
 *     OpenRouter, `chat` manda a opção)
 *   - https://trustedrouter.com/docs#model-capabilities  (`pricing.tiers`: a faixa do pedido é escolhida
 *     pelo total de tokens de entrada, contando os do cache)
 *   - https://trustedrouter.com/docs#minimum-charges  (os preços publicados já incluem a taxa deles; cada
 *     componente é arredondado para milionésimo de dólar, com mínimo de um por pedido)
 *   - https://trustedrouter.com/docs#upfront-reservation  (402 também quando a reserva do pedido, feita
 *     com o `max_tokens`, passa do saldo)
 *
 * Conferido em 2026-12-28 na lista pública, sem chave: `GET /v1/models?output_modalities=text` devolve a
 * lista inteira numa resposta só (772 itens) e repete a mesma lista com qualquer `limit` ou `offset`. Por
 * isso não há paginação aqui.
 *
 * O `pricing` da lista pode trazer mais do que entrada, saída e leitura de cache, e com qualquer um destes
 * o modelo fica **sem preço**, pela regra de `chargesBeyondTokens`: `tiers` (o preço muda com o tamanho
 * da entrada), `prompt_max` e `completion_max` (os nomes que escolhem o modelo a cada pedido têm uma
 * faixa, e `prompt` é só o começo dela), `request` e `minimum`.
 *
 * Não confirmado contra o servidor real (nenhuma chamada com chave foi feita):
 *   - o pedido em JSON e a conversa: a forma vem da documentação;
 *   - o preço quando outro provedor do mesmo modelo atende: a lista traz um preço por modelo, e a
 *     documentação diz que a cobrança é pela rota que atendeu.
 */
import { z } from "zod";
import type { Brain, BrainFailure, BrainModel, BrainPrice } from "../brain";
import { LIST_TIMEOUT_MS, brainFailureByStatus, chatCompletionJson, chatStream, chatUsageOf, parseEach, requestJson } from "../brain-http";
import { centsPerMillionOf, chargesBeyondTokens } from "./openrouter";

const API_URL = "https://api.trustedrouter.com/v1";
const MODELS_URL = `${API_URL}/models`;

const modelItem = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  context_length: z.number().int().positive().nullish(),
  architecture: z.object({ input_modalities: z.array(z.string()), output_modalities: z.array(z.string()) }),
  pricing: z.object({ prompt: z.string(), completion: z.string(), input_cache_read: z.string().nullish() }).passthrough(),
});
const modelList = z.object({ data: z.array(z.unknown()) });
const keyInfo = z.object({ data: z.object({}).passthrough() });

const readModel =
  (today: string) =>
  (item: unknown): BrainModel | null => {
    const parsed = modelItem.safeParse(item);
    if (!parsed.success) return null;
    const { id, name, context_length, architecture, pricing } = parsed.data;
    // Só texto: entra texto e sai texto. Transcrição, que também devolve texto, só recebe áudio e não conversa.
    if (!architecture.input_modalities.includes("text") || !architecture.output_modalities.includes("text")) return null;
    const input = centsPerMillionOf(pricing.prompt);
    const output = centsPerMillionOf(pricing.completion);
    const cached = centsPerMillionOf(pricing.input_cache_read ?? undefined);
    const price: BrainPrice | undefined =
      input === undefined || output === undefined || chargesBeyondTokens(pricing)
        ? undefined
        : {
            centsPerMillionInputTokens: input,
            centsPerMillionOutputTokens: output,
            ...(cached === undefined ? {} : { centsPerMillionCachedInputTokens: cached }),
            source: MODELS_URL,
            checkedOn: today,
          };
    return {
      id,
      label: name && name.trim() !== "" ? name : id,
      ...(context_length ? { contextTokens: context_length } : {}),
      ...(price ? { price } : {}),
    };
  };

/** O código do erro pelo status. O texto do provedor nunca é lido. */
const failureOf = (status: number): BrainFailure => brainFailureByStatus(status);
/** No pedido, o 403 não é a chave: ela já foi provada em `/key`. Dizer "confira a chave" mandaria ao lugar errado. */
const completionFailureOf = (status: number): BrainFailure => (status === 403 ? "unexpected_response" : failureOf(status));

const brain: Brain = {
  id: "trustedrouter",
  label: "TrustedRouter",
  keyUrl: "https://trustedrouter.com/console/api-keys",

  async listModels(apiKey, options) {
    const timeoutMs = options.timeoutMs ?? LIST_TIMEOUT_MS;
    // A prova da chave vem antes: `/models` é público e daria 200 a uma chave recusada.
    const key = await requestJson(`${API_URL}/key`, { method: "GET", headers: { Authorization: `Bearer ${apiKey}` } }, { fetch: options.fetch, timeoutMs });
    if (!key.ok) return { ok: false, failure: key.status === null ? "unreachable" : failureOf(key.status), status: key.status };
    if (!keyInfo.safeParse(key.body).success) return { ok: false, failure: "unexpected_response", status: key.status };

    const response = await requestJson(`${MODELS_URL}?output_modalities=text`, { method: "GET", headers: {} }, { fetch: options.fetch, timeoutMs });
    if (!response.ok) return { ok: false, failure: response.status === null ? "unreachable" : failureOf(response.status), status: response.status };
    const list = modelList.safeParse(response.body);
    if (!list.success) return { ok: false, failure: "unexpected_response", status: response.status };
    const models = parseEach(list.data.data, readModel(options.today)).sort((a, b) => a.id.localeCompare(b.id));
    return { ok: true, models };
  },

  completeJson(apiKey, request, options) {
    return chatCompletionJson(`${API_URL}/chat/completions`, apiKey, request, { fetch: options.fetch, failureOf: completionFailureOf });
  },

  chat(apiKey, request, options) {
    return chatStream(`${API_URL}/chat/completions`, apiKey, request, {
      fetch: options.fetch,
      failureOf: completionFailureOf,
      includeUsage: true,
      usageOf: chatUsageOf,
      maxTokensField: "max_tokens",
    });
  },
};

export default brain;
