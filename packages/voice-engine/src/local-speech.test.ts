import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import piper from "./synthesizers/piper-local";
import whisper from "./transcribers/whisper-local";
import { localHealth, localPieceAvailable } from "./local-speech";

let server: Server | undefined;
const received: Array<{ path: string; data: Buffer; vocabulary?: string }> = [];
async function fakeService(onTranscribe?: (res: import("node:http").ServerResponse) => void) {
  received.length = 0;
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (data: Buffer) => chunks.push(data));
    req.on("end", () => {
      const path = req.url ?? "";
      received.push({ path, data: Buffer.concat(chunks), vocabulary: req.headers["x-guia-vocabulary"] as string | undefined });
      if (path === "/health") res.end(JSON.stringify({ ready: true }));
      else if (path === "/transcribe") {
        if (onTranscribe) onTranscribe(res);
        else res.end(JSON.stringify({ text: "Farmácia em Marília" }));
      }
      else if (path === "/synthesize") res.end(Buffer.alloc(640)); // silêncio de teste, não voz
      else { res.statusCode = 404; res.end(); }
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server!.address();
  if (!address || typeof address === "string") throw new Error("sem porta");
  return `http://127.0.0.1:${address.port}`;
}
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
  server = undefined;
});

function utterance(session: Awaited<ReturnType<typeof whisper.connect>>) {
  const speech = Buffer.alloc(320 * 12);
  for (let i = 0; i < speech.length; i += 2) speech.writeInt16LE(1100, i);
  session.sendAudio(speech);
  session.sendAudio(Buffer.alloc(320 * 35));
}

describe("peças reais locais do Guia Mais", () => {
  it("confere saúde, não oferece o simulado e recusa peça local indisponível", async () => {
    const url = await fakeService();
    expect(await localHealth({ baseUrl: url })).toEqual({ result: "not_needed" });
    expect(await localPieceAvailable({ id: "simulated", keyless: true })).toBe(false);
    expect(await localPieceAvailable({ id: "fixture", keyless: true, checkKey: async () => ({ result: "unreachable" }) })).toBe(false);
    expect(await localPieceAvailable({ id: "fixture", keyless: true, checkKey: async () => ({ result: "not_needed" }) })).toBe(true);
  });

  it("descarta silêncio, envia PCM depois de uma pausa, entrega turno final corretamente", async () => {
    const url = await fakeService();
    const session = await whisper.connect({ language: "pt-BR", vocabulary: [] }, "", { baseUrl: url });
    const result = new Promise<unknown>((resolve) => session.on("piece", resolve));
    session.sendAudio(Buffer.alloc(320 * 50));
    expect(received.map((r) => r.path)).toEqual(["/health"]);
    const voiced = Buffer.alloc(320 * 12);
    for (let i = 0; i < voiced.length; i += 2) voiced.writeInt16LE(1100, i);
    session.sendAudio(voiced);
    session.sendAudio(Buffer.alloc(320 * 35));
    expect(await result).toMatchObject({ text: "Farmácia em Marília", final: true, startMs: 800, endMs: 1240 });
    expect(received.filter((r) => r.path === "/transcribe")).toHaveLength(1);
    expect(received[1]?.data.length).toBe(320 * (10 + 12 + 35));
    await session.close();
    await session.close();
  });

  it("envia os termos brasileiros como dicas codificadas somente na transcrição", async () => {
    const url = await fakeService();
    const terms = ["Alfa Cell", "João Ramalho", "São Paulo"];
    const session = await whisper.connect({ language: "pt-BR", vocabulary: terms }, "", { baseUrl: url });
    const result = new Promise<unknown>(resolve => session.on("piece", resolve));
    utterance(session);
    await result;
    expect(whisper.maxVocabulary).toBe(50);
    expect(received[0]?.vocabulary).toBeUndefined();
    const header = received.find(r => r.path === "/transcribe")?.vocabulary;
    expect(JSON.parse(Buffer.from(header!, "base64").toString("utf8"))).toEqual(terms);
    await session.close();
  });

  it("recupera uma falha HTTP temporária sem fechar a chamada", async () => {
    let count = 0;
    const url = await fakeService(res => {
      if (++count === 1) { res.statusCode = 503; res.end("{}"); }
      else res.end(JSON.stringify({ text: "São Paulo" }));
    });
    const session = await whisper.connect({ language: "pt-BR", vocabulary: [] }, "", { baseUrl: url });
    const closed = vi.fn();
    session.on("closed", closed);
    const failed = new Promise<Error>(resolve => session.on("error", resolve));
    utterance(session);
    expect(await failed).toMatchObject({ result: "rate_limited", message: "Whisper local: HTTP 503" });
    expect(closed).not.toHaveBeenCalled();
    const piece = new Promise<unknown>(resolve => session.on("piece", resolve));
    utterance(session);
    expect(await piece).toMatchObject({ text: "São Paulo", final: true });
    expect(closed).not.toHaveBeenCalled();
    await session.close();
  });

  it("limita a fila com aviso não fatal e volta a transcrever", async () => {
    let held: import("node:http").ServerResponse | undefined;
    const url = await fakeService(res => {
      if (!held) held = res;
      else res.end(JSON.stringify({ text: "Marília" }));
    });
    const session = await whisper.connect({ language: "pt-BR", vocabulary: [] }, "", { baseUrl: url });
    const closed = vi.fn(), error = vi.fn(), pieces = vi.fn();
    session.on("closed", closed);
    session.on("error", error);
    session.on("piece", pieces);
    for (let i = 0; i < 6; i++) utterance(session);
    expect(error).toHaveBeenCalledTimes(1);
    expect(error.mock.calls[0]?.[0]).toMatchObject({ result: "rate_limited" });
    await vi.waitFor(() => expect(held).toBeDefined());
    held!.end(JSON.stringify({ text: "Farmácia" }));
    await vi.waitFor(() => expect(pieces).toHaveBeenCalledTimes(3));
    expect(closed).not.toHaveBeenCalled();
    expect(received.filter(r => r.path === "/transcribe")).toHaveLength(3);
    utterance(session);
    await vi.waitFor(() => expect(pieces).toHaveBeenCalledTimes(4));
    await session.close();
  });

  it("fecha com falha explicada após três requisições consecutivas malsucedidas", async () => {
    const url = await fakeService(res => { res.statusCode = 500; res.end("{}"); });
    const session = await whisper.connect({ language: "pt-BR", vocabulary: [] }, "", { baseUrl: url });
    const error = vi.fn();
    session.on("error", error);
    const closed = new Promise<string>(resolve => session.on("closed", resolve));
    for (let i = 0; i < 3; i++) utterance(session);
    expect(await closed).toBe("failed");
    expect(error).toHaveBeenCalledTimes(3);
    expect(error.mock.calls[2]?.[0]).toMatchObject({ result: "provider_error", message: "Whisper local: HTTP 500" });
  });

  it("lista a voz e preserva ordem das frases, áudio e consumo sem cobrança", async () => {
    const url = await fakeService();
    expect(await piper.listVoices("", { baseUrl: url })).toMatchObject({ ok: true, voices: [{ id: "pt_BR-cadu-medium" }] });
    const speech = await piper.speak({ voiceId: "pt_BR-cadu-medium", language: "pt-BR" }, "", { baseUrl: url });
    const audio: number[] = [], spoken: number[] = [], costs: unknown[] = [];
    speech.on("audio", (pcm) => audio.push(pcm.length));
    speech.on("spoken", (chars) => spoken.push(chars));
    speech.on("usage", (usage) => costs.push(usage.costMicrocents));
    const done = new Promise<void>((resolve) => speech.on("done", resolve));
    speech.push("Olá. ", { flush: true });
    speech.push("Tudo bem?");
    speech.end();
    await done;
    expect(audio).toEqual([640, 640]);
    expect(spoken).toEqual([5, 14]);
    expect(costs).toEqual([0, 0]);
    expect(received.filter((r) => r.path === "/synthesize").map((r) => JSON.parse(r.data.toString()).text)).toEqual(["Olá. ", "Tudo bem?"]);
  });
});
