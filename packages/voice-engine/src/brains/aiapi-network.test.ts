import { describe, expect, it } from "vitest";
import brain from "./aiapi-network";

// Inventada: não tem a forma de uma chave real, e o teste procura por ela onde não pode aparecer.
const KEY = "chave-inventada-do-teste-aiapi-network";
const TODAY = "2026-12-31";
const API_URL = "https://api.aiapi.network/v1";
const MODELS_URL = `${API_URL}/models`;

type Reply = { status: number; body?: unknown };
interface Sent {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Responde pelo endereço inteiro: um pedido a outro lugar derruba o teste. */
function fakeFetch(routes: { models?: Reply; chat?: Reply }) {
  const sent: Sent[] = [];
  const byUrl: Record<string, Reply | undefined> = { [MODELS_URL]: routes.models, [`${API_URL}/chat/completions`]: routes.chat };
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    const reply = byUrl[url];
    if (!reply) throw new Error(`rota sem resposta no teste: ${url}`);
    return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {}), { status: reply.status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
}

const PRICE = { input_per_1m: 0.0648, cached_input_per_1m: 0.001984, cache_write_per_1m: 0.0648, output_per_1m: 0.24 };
const model = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  object: "model",
  created: 0,
  owned_by: "Laboratório",
  name: `Nome de ${id}`,
  lab: "Laboratório",
  type: "text",
  context_length: 128000,
  price_usd: PRICE,
  list_price_usd: {},
  discount_percent: 0,
  features: ["tools"],
  ...extra,
});

// Na forma documentada de `GET /v1/models` (lida em 2026-12-31), com dados inventados.
const MODELS = {
  object: "list",
  data: [
    model("modelo"),
    model("sem-nome-nem-contexto", { name: null, context_length: null }),
    model("contexto-em-texto", { context_length: "128000" }),
    model("prompt-longo", { long_prompt_prices: [{ above_tokens: 200000, price_usd: PRICE, list_price_usd: {} }] }),
    model("escrita-mais-cara", { price_usd: { ...PRICE, cache_write_per_1m: 0.081 } }),
    model("sem-saida", { price_usd: { input_per_1m: 1 } }),
    model("sem-preco", { price_usd: null }),
    model("imagem", { type: "image", price_usd: { per_unit: 0.04, unit: "image" } }),
    model("vetores", { type: "embeddings" }),
    model("tipo-nulo", { type: null }),
    { object: "model", type: "text" },
    null,
  ],
};
const WITHOUT_PRICE = ["escrita-mais-cara", "prompt-longo", "sem-preco", "sem-saida"];

async function listed() {
  const { fetch, sent } = fakeFetch({ models: { status: 200, body: MODELS } });
  const result = await brain.listModels(KEY, { fetch, today: TODAY });
  if (!result.ok) throw new Error("lista falhou");
  return { models: result.models, sent };
}

describe("brains/aiapi-network: lista de modelos", () => {
  it("a lista, pedida com a chave, é a prova dela: um pedido só", async () => {
    const { sent } = await listed();
    expect(sent.map((s) => s.url)).toEqual([MODELS_URL]);
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${KEY}`);
  });

  it("só modelos de texto; um item fora da forma sai, e o resto da lista fica", async () => {
    const { models } = await listed();
    expect(models.map((m) => m.id)).toEqual(["contexto-em-texto", "escrita-mais-cara", "modelo", "prompt-longo", "sem-nome-nem-contexto", "sem-preco", "sem-saida"]);
  });

  it("o preço vem da lista: dólar por milhão vira centavo por milhão, com a URL e o dia da leitura", async () => {
    const { models } = await listed();
    const price = { centsPerMillionInputTokens: 6.48, centsPerMillionCachedInputTokens: 0.1984, centsPerMillionOutputTokens: 24, source: MODELS_URL, checkedOn: TODAY };
    expect(models.find((m) => m.id === "modelo")).toEqual({ id: "modelo", label: "Nome de modelo", contextTokens: 128000, price });
    // Sem nome e sem contexto: o rótulo é o id, e o contexto fica ausente.
    expect(models.find((m) => m.id === "sem-nome-nem-contexto")).toEqual({ id: "sem-nome-nem-contexto", label: "sem-nome-nem-contexto", price });
    expect(models.find((m) => m.id === "contexto-em-texto")).toEqual({ id: "contexto-em-texto", label: "Nome de contexto-em-texto", price });
  });

  it("preço que muda com o prompt, com escrita em cache mais cara ou incompleto fica desconhecido, nunca abaixo do cobrado", async () => {
    const { models } = await listed();
    expect(models.filter((m) => !("price" in m)).map((m) => m.id)).toEqual(WITHOUT_PRICE);
  });

  it.each([
    [401, "rejected"],
    [403, "rejected"],
    [429, "rate_limited"],
    [500, "provider_error"],
  ] as const)("a lista com status %i é %s, sem o texto do provedor e sem a chave", async (status, failure) => {
    const { fetch } = fakeFetch({ models: { status, body: { error: { message: `algo sobre ${KEY}` } } } });
    expect(await brain.listModels(KEY, { fetch, today: TODAY })).toEqual({ ok: false, failure, status });
  });

  it.each([[[]], [{ data: null }], ["<html></html>"]])("resposta fora da forma é unexpected_response: %j", async (body) => {
    const { fetch } = fakeFetch({ models: { status: 200, body } });
    expect(await brain.listModels(KEY, { fetch, today: TODAY })).toMatchObject({ ok: false, failure: "unexpected_response" });
  });
});

const SCHEMA = { name: "analise", strict: { type: "object" }, google: { type: "OBJECT" } };
const REQUEST = { model: "modelo", prompt: "Leia a ligação.", schema: SCHEMA, timeoutMs: 30_000 };

describe("brains/aiapi-network: pedido em JSON", () => {
  it("pede json_schema em /v1/chat/completions e devolve o texto e o consumo", async () => {
    const { fetch, sent } = fakeFetch({
      chat: {
        status: 200,
        body: {
          choices: [{ message: { role: "assistant", content: '{"summary":"ok"}' } }],
          usage: { prompt_tokens: 50, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 20 }, cost_usd: 0.0001 },
        },
      },
    });
    expect(await brain.completeJson(KEY, REQUEST, { fetch })).toEqual({
      ok: true,
      text: '{"summary":"ok"}',
      model: "modelo",
      usage: { inputTokens: 30, cachedInputTokens: 20, outputTokens: 10 },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`${API_URL}/chat/completions`);
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toEqual({
      model: "modelo",
      messages: [{ role: "user", content: "Leia a ligação." }],
      response_format: { type: "json_schema", json_schema: { name: "analise", strict: true, schema: SCHEMA.strict } },
    });
  });

  it.each([
    [401, "rejected"],
    [402, "no_credit"],
    // A chave já foi provada pela lista: aqui o 403 não é ela.
    [403, "unexpected_response"],
    [429, "rate_limited"],
    [502, "provider_error"],
    [400, "unexpected_response"],
  ] as const)("status %i é %s, sem o texto do provedor e sem a chave", async (status, failure) => {
    const { fetch } = fakeFetch({ chat: { status, body: { error: { message: `algo sobre ${KEY}` } } } });
    expect(await brain.completeJson(KEY, REQUEST, { fetch })).toEqual({ ok: false, failure, status, model: "modelo", usage: {} });
  });
});

const CHAT_REQUEST = {
  model: "modelo",
  messages: [{ role: "user" as const, content: "Oi" }],
  tools: [{ name: "agendar", description: "Marca um horário.", parameters: { type: "object" } }],
  timeoutMs: 5_000,
  maxTokens: 321,
};

/** Roda a conversa até `done` ou `error` e devolve os eventos em ordem. */
async function chatEvents(fetch: typeof globalThis.fetch): Promise<unknown[][]> {
  const chat = brain.chat?.(KEY, CHAT_REQUEST, { fetch });
  if (!chat) throw new Error("sem chat");
  const events: unknown[][] = [];
  await new Promise<void>((resolve) => {
    chat.on("text", (delta) => events.push(["text", delta]));
    chat.on("toolCall", (call) => events.push(["toolCall", call]));
    chat.on("usage", (usage, estimated) => events.push(["usage", usage, estimated]));
    chat.on("done", () => {
      events.push(["done"]);
      resolve();
    });
    chat.on("error", (failure, status) => {
      events.push(["error", failure, status]);
      resolve();
    });
  });
  return events;
}

const sseOf = (...chunks: unknown[]): string => chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";

describe("brains/aiapi-network: chat em streaming", () => {
  it("pede o consumo com `stream_options.include_usage`, e entrega texto, ferramenta e consumo declarado", async () => {
    const { fetch, sent } = fakeFetch({
      chat: {
        status: 200,
        body: sseOf(
          { choices: [{ index: 0, delta: { content: "Bom dia" } }] },
          { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "agendar", arguments: '{"dia"' } }] } }] },
          { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ':"terça"}' } }] }, finish_reason: "tool_calls" }] },
          { choices: [], usage: { prompt_tokens: 50, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 10 }, cost_usd: 0.000009 } },
        ),
      },
    });
    const events = await chatEvents(fetch);
    expect(sent.map((s) => s.url)).toEqual([`${API_URL}/chat/completions`]);
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toMatchObject({ model: "modelo", stream: true, stream_options: { include_usage: true }, max_tokens: 321 });
    expect(events).toEqual([
      ["text", "Bom dia"],
      ["toolCall", { id: "c1", name: "agendar", args: '{"dia":"terça"}' }],
      ["usage", { inputTokens: 40, cachedInputTokens: 10, outputTokens: 4 }, false],
      ["done"],
    ]);
  });

  it.each([
    [402, "no_credit"],
    [403, "unexpected_response"],
    [429, "rate_limited"],
  ] as const)("a recusa %i cai em %s, sem custo e sem a chave", async (status, failure) => {
    const { fetch } = fakeFetch({ chat: { status, body: { error: { message: `algo sobre ${KEY}` } } } });
    expect(await chatEvents(fetch)).toEqual([
      ["usage", {}, false],
      ["error", failure, status],
    ]);
  });
});
