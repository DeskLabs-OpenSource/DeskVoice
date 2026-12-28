import { describe, expect, it } from "vitest";
import brain from "./trustedrouter";

// Inventada: não tem a forma de uma chave real, e o teste procura por ela onde não pode aparecer.
const KEY = "chave-inventada-do-teste-trustedrouter";
const TODAY = "2026-12-28";
const API_URL = "https://api.trustedrouter.com/v1";
const MODELS_URL = `${API_URL}/models`;

type Reply = { status: number; body?: unknown };
interface Sent {
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

/** Responde pelo endereço inteiro, sem a busca: um pedido a outro lugar derruba o teste. */
function fakeFetch(routes: { key?: Reply; models?: Reply; chat?: Reply }) {
  const sent: Sent[] = [];
  const byUrl: Record<string, Reply | undefined> = { [`${API_URL}/key`]: routes.key, [MODELS_URL]: routes.models, [`${API_URL}/chat/completions`]: routes.chat };
  const fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: init.headers as Record<string, string>, body: typeof init.body === "string" ? JSON.parse(init.body) : undefined });
    const reply = byUrl[url.split("?")[0] ?? ""];
    if (!reply) throw new Error(`rota sem resposta no teste: ${url}`);
    return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {}), { status: reply.status });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, sent };
}

const KEY_OK: Reply = { status: 200, body: { data: { label: "inventada", limit: null, limit_remaining: null, usage: 0 } } };

const textModel = (id: string, pricing: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id,
  name: `Nome de ${id}`,
  created: 0,
  context_length: 128000,
  architecture: { modality: "text->text", input_modalities: ["text"], output_modalities: ["text"] },
  pricing,
  ...extra,
});

// Na forma de `GET /v1/models?output_modalities=text` (lista pública lida em 2026-12-28), com dados inventados.
const TOKENS = { prompt: "0.0000025", completion: "0.00001" };
const MODELS = {
  object: "list",
  data: [
    textModel("inventor/modelo", { ...TOKENS, input_cache_read: "0.00000125" }),
    textModel("inventor/sem-contexto", TOKENS, { name: null, context_length: null }),
    textModel("inventor/visao", TOKENS, { architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } }),
    // O preço muda com o tamanho da entrada: `prompt` e `completion` são só os da primeira faixa.
    textModel("inventor/com-faixas", {
      ...TOKENS,
      tiers: [
        { max_prompt_tokens: 100000, ...TOKENS },
        { max_prompt_tokens: null, prompt: "0.000005", completion: "0.00002" },
      ],
    }),
    // Um nome que escolhe o modelo a cada pedido: `prompt` é só o começo da faixa.
    textModel("trustedrouter/auto", { ...TOKENS, prompt_max: "0.000005", completion_max: "0.00002" }),
    textModel("inventor/com-pedido", { ...TOKENS, request: "0.005" }),
    textModel("inventor/com-minimo", { ...TOKENS, minimum: "0.001" }),
    textModel("trustedrouter/orquestrador", { prompt: "-1", completion: "-1" }),
    // Transcrição devolve texto, mas só recebe áudio. Busca só cobra por pedido. Nenhuma das duas conversa.
    textModel("inventor/transcricao", TOKENS, { architecture: { input_modalities: ["audio"], output_modalities: ["text"] } }),
    textModel("inventor/busca", { request: "0.0008" }),
    { name: "sem id" },
    null,
  ],
};
const WITHOUT_PRICE = ["inventor/com-faixas", "inventor/com-minimo", "inventor/com-pedido", "trustedrouter/auto", "trustedrouter/orquestrador"];

async function listed() {
  const { fetch, sent } = fakeFetch({ key: KEY_OK, models: { status: 200, body: MODELS } });
  const result = await brain.listModels(KEY, { fetch, today: TODAY });
  if (!result.ok) throw new Error("lista falhou");
  return { models: result.models, sent };
}

describe("brains/trustedrouter: lista de modelos", () => {
  it("prova a chave em /key e lê a lista pública sem a chave, num pedido só", async () => {
    const { sent } = await listed();
    expect(sent.map((s) => s.url)).toEqual([`${API_URL}/key`, `${MODELS_URL}?output_modalities=text`]);
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(sent[1])).not.toContain(KEY);
  });

  it("só modelos que recebem e devolvem texto, descartando o que sai da forma", async () => {
    const { models } = await listed();
    expect(models.map((m) => m.id)).toEqual([
      "inventor/com-faixas",
      "inventor/com-minimo",
      "inventor/com-pedido",
      "inventor/modelo",
      "inventor/sem-contexto",
      "inventor/visao",
      "trustedrouter/auto",
      "trustedrouter/orquestrador",
    ]);
  });

  it("o preço vem da lista: dólar por token vira centavo por milhão, com a URL e o dia da leitura", async () => {
    const { models } = await listed();
    expect(models.find((m) => m.id === "inventor/modelo")).toEqual({
      id: "inventor/modelo",
      label: "Nome de inventor/modelo",
      contextTokens: 128000,
      // US$ 2,50, US$ 1,25 e US$ 10 por milhão de tokens.
      price: { centsPerMillionInputTokens: 250, centsPerMillionCachedInputTokens: 125, centsPerMillionOutputTokens: 1000, source: MODELS_URL, checkedOn: TODAY },
    });
    // Sem nome e sem contexto publicados: o rótulo é o id, e o contexto fica ausente.
    expect(models.find((m) => m.id === "inventor/sem-contexto")).toEqual({
      id: "inventor/sem-contexto",
      label: "inventor/sem-contexto",
      price: { centsPerMillionInputTokens: 250, centsPerMillionOutputTokens: 1000, source: MODELS_URL, checkedOn: TODAY },
    });
  });

  it("preço que muda por faixa, por modelo escolhido, por pedido ou com mínimo fica desconhecido, nunca abaixo do cobrado", async () => {
    const { models } = await listed();
    expect(models.filter((m) => !("price" in m)).map((m) => m.id)).toEqual(WITHOUT_PRICE);
  });

  it("/key 401 é rejected e a lista, que é pública, nem é pedida", async () => {
    const { fetch, sent } = fakeFetch({ key: { status: 401, body: { error: { code: "unauthorized", message: "Invalid API key", status: 401 } } }, models: { status: 200, body: MODELS } });
    expect(await brain.listModels(KEY, { fetch, today: TODAY })).toEqual({ ok: false, failure: "rejected", status: 401 });
    expect(sent.map((s) => s.url)).toEqual([`${API_URL}/key`]);
  });

  it.each([
    [402, "no_credit"],
    [429, "rate_limited"],
    [503, "provider_error"],
  ] as const)("/key com status %i é %s", async (status, failure) => {
    const { fetch } = fakeFetch({ key: { status, body: { error: { message: `algo sobre ${KEY}` } } } });
    expect(await brain.listModels(KEY, { fetch, today: TODAY })).toEqual({ ok: false, failure, status });
  });

  it("resposta fora da forma é unexpected_response, na chave e na lista; lista fora do ar traz o motivo dela", async () => {
    const list = async (routes: Parameters<typeof fakeFetch>[0]) => brain.listModels(KEY, { fetch: fakeFetch(routes).fetch, today: TODAY });
    expect(await list({ key: { status: 200, body: { nada: true } } })).toEqual({ ok: false, failure: "unexpected_response", status: 200 });
    expect(await list({ key: KEY_OK, models: { status: 200, body: { data: "não é lista" } } })).toEqual({ ok: false, failure: "unexpected_response", status: 200 });
    expect(await list({ key: KEY_OK, models: { status: 503 } })).toEqual({ ok: false, failure: "provider_error", status: 503 });
  });
});

const SCHEMA = { name: "analise", strict: { type: "object" }, google: { type: "OBJECT" } };
const REQUEST = { model: "inventor/modelo", prompt: "Leia a ligação.", schema: SCHEMA, timeoutMs: 30_000 };

describe("brains/trustedrouter: pedido em JSON", () => {
  it("pede json_schema em /v1/chat/completions e devolve o texto e o consumo", async () => {
    const { fetch, sent } = fakeFetch({
      chat: {
        status: 200,
        body: {
          choices: [{ message: { role: "assistant", content: '{"summary":"ok"}' } }],
          usage: { prompt_tokens: 50, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 20 }, cost_microdollars: 100, total_cost_microdollars: 100 },
        },
      },
    });
    expect(await brain.completeJson(KEY, REQUEST, { fetch })).toEqual({
      ok: true,
      text: '{"summary":"ok"}',
      model: "inventor/modelo",
      usage: { inputTokens: 30, cachedInputTokens: 20, outputTokens: 10 },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`${API_URL}/chat/completions`);
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toEqual({
      model: "inventor/modelo",
      messages: [{ role: "user", content: "Leia a ligação." }],
      response_format: { type: "json_schema", json_schema: { name: "analise", strict: true, schema: SCHEMA.strict } },
    });
  });

  it.each([
    [401, "rejected"],
    [402, "no_credit"],
    // A chave já foi provada em /key: aqui o 403 não é ela.
    [403, "unexpected_response"],
    [429, "rate_limited"],
    [502, "provider_error"],
    [400, "unexpected_response"],
  ] as const)("status %i é %s, sem o texto do provedor e sem a chave", async (status, failure) => {
    const { fetch } = fakeFetch({ chat: { status, body: { error: { message: `algo sobre ${KEY}` } } } });
    expect(await brain.completeJson(KEY, REQUEST, { fetch })).toEqual({ ok: false, failure, status, model: "inventor/modelo", usage: {} });
  });
});

const CHAT_REQUEST = {
  model: "inventor/modelo",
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

describe("brains/trustedrouter: chat em streaming", () => {
  it("pede o consumo com `stream_options.include_usage`, e entrega texto, ferramenta e consumo declarado", async () => {
    const { fetch, sent } = fakeFetch({
      chat: {
        status: 200,
        body: sseOf(
          { choices: [{ index: 0, delta: { content: "Bom dia" } }] },
          { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "agendar", arguments: '{"dia"' } }] } }] },
          { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ':"terça"}' } }] }, finish_reason: "tool_calls" }] },
          { choices: [], usage: { prompt_tokens: 50, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 10 }, cost_microdollars: 9 } },
        ),
      },
    });
    const events = await chatEvents(fetch);
    expect(sent.map((s) => s.url)).toEqual([`${API_URL}/chat/completions`]);
    expect(sent[0]?.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(sent[0]?.body).toMatchObject({ model: "inventor/modelo", stream: true, stream_options: { include_usage: true }, max_tokens: 321 });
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
