/**
 * Ollama local, pela API compatível com OpenAI.
 * https://docs.ollama.com/api/openai-chat-completions
 * https://docs.ollama.com/api/openai-models
 * O nome fixo impede que uma credencial ou argumento do modelo escolha um destino de rede.
 * O serviço deve rodar na rede privada do DeskVoice com OLLAMA_NO_CLOUD=1.
 */
import { z } from "zod";
import type { Brain, BrainModel } from "../brain";
import { brainFailureByStatus, chatCompletionJson, chatStream, chatUsageOf, LIST_TIMEOUT_MS, parseEach, requestJson } from "../brain-http";

const URL = "http://ollama:11434/v1";
const source = "https://docs.ollama.com/api/openai-chat-completions";
const itemSchema = z.object({ id: z.string().min(1), object: z.literal("model") });
const listSchema = z.object({ object: z.literal("list"), data: z.array(z.unknown()) });
const isCloud = (id: string) => /(?:^|[:-])cloud(?:$|[-:])|:remote$/i.test(id);

const brain: Brain = {
  id: "ollama",
  label: "Ollama (local)",
  keyUrl: "https://docs.ollama.com/",
  async listModels(_apiKey, options) {
    const response = await requestJson(`${URL}/models`, { method: "GET", headers: {} }, { fetch: options.fetch, timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS });
    if (!response.ok) return { ok: false, failure: brainFailureByStatus(response.status), status: response.status };
    const list = listSchema.safeParse(response.body);
    if (!list.success) return { ok: false, failure: "unexpected_response", status: response.status };
    const models = parseEach<BrainModel>(list.data.data, (item) => {
      const parsed = itemSchema.safeParse(item);
      if (!parsed.success || isCloud(parsed.data.id)) return null;
      const { id } = parsed.data;
      // Zero de cobrança por token de um serviço local. Hardware e energia não são medidos aqui.
      return { id, label: id, price: { centsPerMillionInputTokens: 0, centsPerMillionOutputTokens: 0, source, checkedOn: options.today } };
    }).sort((a, b) => a.id.localeCompare(b.id));
    return { ok: true, models };
  },
  completeJson(_apiKey, request, options) {
    return chatCompletionJson(`${URL}/chat/completions`, "ollama", request, { fetch: options.fetch, failureOf: brainFailureByStatus });
  },
  chat(_apiKey, request, options) {
    return chatStream(`${URL}/chat/completions`, "ollama", { ...request, maxTokens: Math.min(request.maxTokens ?? 400, 400) }, { fetch: options.fetch, failureOf: brainFailureByStatus, includeUsage: true, usageOf: chatUsageOf, maxTokensField: "max_tokens" });
  },
};

export default brain;
