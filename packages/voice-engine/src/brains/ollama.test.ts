import { describe, expect, it, vi } from "vitest";
import brain from "./ollama";

const today = "2026-12-24";
describe("cérebro Ollama local", () => {
  it("lista modelos locais sem enviar chaves e exclui os modelos cloud", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({
      object: "list", data: [
        { id: "qwen2.5:3b", object: "model" },
        { id: "modelo:cloud", object: "model" },
        { id: "modelo:3b-cloud", object: "model" },
        { id: "qwen2.5:3b", object: "model" },
        { id: "", object: "model" },
      ],
    }));
    const result = await brain.listModels("never-send-this", { fetch, today });
    expect(result).toMatchObject({ ok: true, models: [{ id: "qwen2.5:3b", price: { centsPerMillionInputTokens: 0, centsPerMillionOutputTokens: 0 } }] });
    expect(fetch).toHaveBeenCalledWith("http://ollama:11434/v1/models", expect.objectContaining({ headers: {} }));
  });
  it("trata Ollama indisponível", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValue(new Error("offline"));
    expect(await brain.listModels("ollama", { fetch, today })).toEqual({ ok: false, failure: "unreachable", status: null });
  });
  it("usa o endpoint local no pedido JSON", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(Response.json({ choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    const result = await brain.completeJson("never-send-this", { model: "qwen2.5:3b", prompt: "JSON", schema: { name: "teste", strict: {}, google: {} }, timeoutMs: 1000 }, { fetch });
    expect(result).toMatchObject({ ok: true, text: "{}", usage: { inputTokens: 3, outputTokens: 1 } });
    expect(fetch).toHaveBeenCalledWith("http://ollama:11434/v1/chat/completions", expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer ollama" }) }));
  });
  it("conversa por streaming e informa consumo", async () => {
    const payload = [
      { choices: [{ delta: { content: "Olá" } }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 1 } },
    ].map((piece) => `data: ${JSON.stringify(piece)}\n\n`).join("") + "data: [DONE]\n\n";
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(payload));
    const chat = brain.chat?.("ollama", { model: "qwen2.5:3b", messages: [{ role: "user", content: "Olá" }], tools: [], timeoutMs: 1000, maxTokens: 100 }, { fetch });
    if (!chat) throw new Error("chat ausente");
    const texts: string[] = [];
    chat.on("text", (text) => texts.push(text));
    await new Promise<void>((resolve, reject) => {
      chat.on("done", resolve);
      chat.on("error", (failure) => reject(new Error(failure)));
    });
    expect(texts).toEqual(["Olá"]);
    expect(fetch).toHaveBeenCalledWith("http://ollama:11434/v1/chat/completions", expect.objectContaining({ method: "POST" }));
  });
});
