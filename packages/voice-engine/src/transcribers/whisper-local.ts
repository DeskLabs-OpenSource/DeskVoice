import { z } from "zod";
import { checkVocabulary, VOCABULARY_MAX_TERMS } from "@deskvoice/core";
import { LOCAL_SPEECH_URL, localHealth } from "../local-speech";
import { TranscriberOpenError, TranscriberTurnError, type StreamingTranscriber, type StreamingTranscription, type StreamingTranscriptionEvents } from "../types";

/** Whisper local em CPU: turnos por energia e pausa, não transcrição parcial.
 * O serviço recebe PCM16 8 kHz, devolve texto JSON. Sem rede externa.
 * https://github.com/SYSTRAN/faster-whisper — integração HTTP própria em deploy/guia-speech.
 */
const FRAME = 320; // 20 ms, PCM16 8 kHz
const PAUSE_FRAMES = 35;
const MIN_VOICED_FRAMES = 4;
const MAX_FRAMES = 750;
const LEAD_FRAMES = 10;
const MAX_PENDING = 3;
const MAX_QUEUE_AGE_MS = 15_000;
const MAX_CONSECUTIVE_FAILURES = 3;
const transcript = z.object({ text: z.string().max(4000) });

class LocalTranscription implements StreamingTranscription {
  private listeners = new Map<keyof StreamingTranscriptionEvents, Array<(...args: unknown[]) => void>>();
  private tail = Buffer.alloc(0);
  private lead: Buffer[] = [];
  private frames: Buffer[] = [];
  private voiced = 0;
  private silent = 0;
  private frameNumber = 0;
  private start = 0;
  private pending = 0;
  private failures = 0;
  private saturated = false;
  private queue = Promise.resolve();
  private aborted = new AbortController();
  private closed = false;

  constructor(
    private readonly baseUrl: string,
    private readonly vocabularyHeader: string,
    private readonly request: typeof fetch = fetch,
  ) {}

  on<K extends keyof StreamingTranscriptionEvents>(event: K, handler: StreamingTranscriptionEvents[K]): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), handler as (...args: unknown[]) => void]);
  }
  private emit<K extends keyof StreamingTranscriptionEvents>(event: K, ...args: Parameters<StreamingTranscriptionEvents[K]>): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }

  sendAudio(pcm: Buffer): void {
    if (this.closed) return;
    const all = Buffer.concat([this.tail, pcm]);
    let offset = 0;
    for (; offset + FRAME <= all.length; offset += FRAME) this.frame(Buffer.from(all.subarray(offset, offset + FRAME)));
    this.tail = Buffer.from(all.subarray(offset));
  }

  private frame(pcm: Buffer): void {
    this.frameNumber++;
    let square = 0;
    for (let i = 0; i < pcm.length; i += 2) square += pcm.readInt16LE(i) ** 2;
    const speech = Math.sqrt(square / (FRAME / 2)) >= 220;
    if (this.frames.length === 0) {
      if (!speech) {
        this.lead.push(pcm);
        if (this.lead.length > LEAD_FRAMES) this.lead.shift();
        return;
      }
      this.frames = this.lead;
      this.start = (this.frameNumber - this.lead.length - 1) * 20;
      this.lead = [];
    }
    this.frames.push(pcm);
    if (speech) { this.voiced++; this.silent = 0; }
    else this.silent++;
    if (this.silent >= PAUSE_FRAMES || this.frames.length >= MAX_FRAMES) this.flush();
  }

  private flush(): void {
    const frames = this.frames;
    const enough = this.voiced >= MIN_VOICED_FRAMES;
    const startMs = this.start;
    const endMs = (this.frameNumber - this.silent) * 20;
    this.frames = [];
    this.voiced = this.silent = 0;
    if (!enough || this.closed) return;
    if (this.pending >= MAX_PENDING) {
      // Nunca derrube a chamada só porque a CPU ainda está processando falas anteriores.
      // Limite a fila; avise uma vez por período de saturação.
      if (!this.saturated) {
        this.saturated = true;
        this.emit("error", new TranscriberTurnError("rate_limited", "Whisper local: fila de áudio cheia; fala descartada"));
      }
      return;
    }
    const audio = Buffer.concat(frames);
    const queuedAt = Date.now();
    this.pending++;
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      if (Date.now() - queuedAt > MAX_QUEUE_AGE_MS) {
        this.emit("error", new TranscriberTurnError("rate_limited", "Whisper local: fala aguardou demais na fila"));
        return;
      }
      const response = await this.request(`${this.baseUrl}/transcribe`, {
        method: "POST", headers: { "content-type": "application/octet-stream", ...(this.vocabularyHeader && { "x-guia-vocabulary": this.vocabularyHeader }) },
        body: new Uint8Array(audio), signal: AbortSignal.any([this.aborted.signal, AbortSignal.timeout(45_000)]),
      });
      if (!response.ok) throw new TranscriberOpenError(
        response.status === 429 || response.status === 503 ? "rate_limited" : "provider_error",
        `Whisper local: HTTP ${response.status}`,
      );
      const result = transcript.parse(await response.json());
      this.failures = 0;
      if (!this.closed && result.text.trim()) this.emit("piece", { text: result.text.trim(), final: true, alternatives: [], startMs, endMs });
    }).catch((error: unknown) => {
      if (this.closed) return;
      // Mensagens contêm somente a categoria da falha, nunca conteúdo de áudio.
      const reason = error instanceof TranscriberOpenError ? error.result : "unreachable";
      const message = error instanceof TranscriberOpenError ? error.message : "Whisper local: requisição falhou";
      if (++this.failures >= MAX_CONSECUTIVE_FAILURES) {
        this.finish("failed", new TranscriberOpenError(reason, message));
      } else {
        this.emit("error", new TranscriberTurnError(reason, message));
      }
    }).finally(() => {
      this.pending--;
      if (this.pending === 0) this.saturated = false;
    });
  }

  private finish(reason: string, error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.aborted.abort();
    this.emit("usage", { seconds: this.frameNumber * 0.02 });
    if (error) this.emit("error", error);
    this.emit("closed", reason);
  }
  async close(): Promise<void> { this.finish("client"); }
}

const piece: StreamingTranscriber = {
  id: "whisper-local", label: "Whisper (local)", provider: "Whisper",
  processingLocation: { kind: "this-server" }, keyless: true, maxVocabulary: VOCABULARY_MAX_TERMS,
  pricing: { centsPerMinute: 0, source: "Inferência local sem cobrança por chamada; https://github.com/SYSTRAN/faster-whisper", checkedOn: "2026-12-24" },
  checkKey: (_key, options) => localHealth(options),
  async connect(config, _key, options) {
    const baseUrl = options?.baseUrl ?? LOCAL_SPEECH_URL;
    const check = await localHealth({ baseUrl });
    if (check.result !== "not_needed") throw new TranscriberOpenError("unreachable", "Whisper local: serviço indisponível");
    // O cabeçalho ASCII carrega somente as dicas da organização desta chamada.
    // Limite o tamanho para o HTTP e para o prompt pequeno do Whisper.
    const terms: string[] = [];
    const checked = checkVocabulary(config.vocabulary.slice(0, VOCABULARY_MAX_TERMS));
    if (checked.ok) {
      for (const term of checked.terms) {
        if (Buffer.byteLength(JSON.stringify([...terms, term]), "utf8") > 2000) break;
        terms.push(term);
      }
    }
    const header = terms.length ? Buffer.from(JSON.stringify(terms), "utf8").toString("base64") : "";
    return new LocalTranscription(baseUrl, header);
  },
};
export default piece;
