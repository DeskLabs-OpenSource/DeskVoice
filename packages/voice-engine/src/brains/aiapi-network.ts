/**
 * Cérebro AI API (aiapi.network): os modelos de texto que a chave alcança, com o preço da própria lista,
 * um pedido com saída em JSON e a conversa em streaming, com ferramentas (`chat`). A API segue a forma da
 * OpenAI; a lista de modelos tem forma própria, com o preço em dólar por milhão de tokens.
 *
 * Documentação oficial consultada em 2026-12-31:
 *   - https://docs.aiapi.network/api-reference/models  (`GET /v1/models`, `Authorization: Bearer`: "Every
 *     model your key can use, with the prices you pay". Exige a chave, 401 `invalid_api_key` ou
 *     `key_expired`, 403 com a chave pausada: a própria lista é a prova da chave. Vem inteira, sem
 *     paginação. `data[]` com `id`, `name`, `type` (`text`, `image`, `video`, `audio`, `embeddings`),
 *     `context_length`, `price_usd` e, em alguns modelos, `long_prompt_prices`)
 *   - https://docs.aiapi.network/api-reference/chat-completions  (`POST /v1/chat/completions`;
 *     `response_format` só nos modelos com saída estruturada)
 *   - https://docs.aiapi.network/streaming  (`stream_options.include_usage` traz o consumo no último
 *     pedaço; linhas `: ping` a ignorar; o modelo termina a resposta, e ela é cobrada inteira, mesmo se a
 *     conexão cair: por isso o `max_tokens` importa)
 *   - https://docs.aiapi.network/api-reference/errors  (401 chave, 402 sem saldo ou limite da chave, 403
 *     chave pausada ou modelo fora da chave, 429 limite, 5xx modelo ou serviço fora)
 *
 * Fica **sem preço**, pela mesma regra do OpenRouter (nunca mostrar menos do que o cobrado):
 *   - o modelo com `long_prompt_prices`, porque o preço muda com o tamanho da entrada;
 *   - o modelo cuja escrita em cache custa mais que a entrada, tarifa que o `BrainPrice` não cobra.
 *
 * Não confirmado contra o servidor real (nenhuma chamada com chave foi feita): a lista, o pedido em JSON
 * e a conversa. A forma vem da documentação.
 */
import { z } from "zod";
import type { Brain, BrainFailure, BrainModel, BrainPrice } from "../brain";
import { LIST_TIMEOUT_MS, brainFailureByStatus, chatCompletionJson, chatStream, chatUsageOf, parseEach, requestJson } from "../brain-http";

const API_URL = "https://api.aiapi.network/v1";
const MODELS_URL = `${API_URL}/models`;

const dollars = z.number().nonnegative();
const priceUsd = z.object({
  input_per_1m: dollars,
  output_per_1m: dollars,
  cached_input_per_1m: dollars.optional(),
  cache_write_per_1m: dollars.optional(),
});
const modelItem = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  type: z.literal("text"),
  context_length: z.number().int().positive().nullish().catch(undefined),
  price_usd: z.unknown().optional(),
  long_prompt_prices: z.unknown().optional(),
});
const modelList = z.object({ data: z.array(z.unknown()) });

/** Dólar para centavo, sem o ruído do ponto flutuante (0.0648 × 100 = 6.4799999999999995). */
const cents = (value: number): number => Number((value * 100).toPrecision(12));

const isAbsentOrEmpty = (value: unknown): boolean => value === undefined || value === null || (Array.isArray(value) && value.length === 0);

const readPrice = (pricing: unknown, longPrompt: unknown, today: string): BrainPrice | undefined => {
  const price = priceUsd.safeParse(pricing).data;
  if (!price || !isAbsentOrEmpty(longPrompt)) return undefined;
  if ((price.cache_write_per_1m ?? 0) > price.input_per_1m) return undefined;
  return {
    centsPerMillionInputTokens: cents(price.input_per_1m),
    centsPerMillionOutputTokens: cents(price.output_per_1m),
    ...(price.cached_input_per_1m === undefined ? {} : { centsPerMillionCachedInputTokens: cents(price.cached_input_per_1m) }),
    source: MODELS_URL,
    checkedOn: today,
  };
};

const readModel =
  (today: string) =>
  (item: unknown): BrainModel | null => {
    const parsed = modelItem.safeParse(item);
    if (!parsed.success) return null;
    const { id, name, context_length, price_usd, long_prompt_prices } = parsed.data;
    const price = readPrice(price_usd, long_prompt_prices, today);
    return {
      id,
      label: name && name.trim() !== "" ? name : id,
      ...(context_length ? { contextTokens: context_length } : {}),
      ...(price ? { price } : {}),
    };
  };

/** O código do erro pelo status. O texto do provedor nunca é lido. */
const failureOf = (status: number): BrainFailure => brainFailureByStatus(status);
/** No pedido, o 403 não é a chave recusada: ela já foi provada pela lista. Pode ser um modelo fora da chave. */
const completionFailureOf = (status: number): BrainFailure => (status === 403 ? "unexpected_response" : failureOf(status));

const brain: Brain = {
  id: "aiapi-network",
  label: "AI API (aiapi.network)",
  keyUrl: "https://aiapi.network/keys",

  async listModels(apiKey, options) {
    const response = await requestJson(
      MODELS_URL,
      { method: "GET", headers: { Authorization: `Bearer ${apiKey}` } },
      { fetch: options.fetch, timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS },
    );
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
