import { z } from "zod";
import { LOCAL_SPEECH_URL, localHealth } from "../local-speech";
import { TranscriberOpenError, type StreamingTranscriber, type StreamingTranscription, type StreamingTranscriptionEvents } from "../types";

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
  private queue = Promise.resolve();
  private aborted = new AbortController();
  private closed = false;

  constructor(private readonly baseUrl: string, private readonly request: typeof fetch = fetch) {}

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
    if (this.pending >= MAX_PENDING) { this.finish("overloaded", new Error("Whisper local: fila cheia")); return; }
    const audio = Buffer.concat(frames);
    this.pending++;
    this.queue = this.queue.then(async () => {
      if (this.closed) return;
      const response = await this.request(`${this.baseUrl}/transcribe`, {
        method: "POST", headers: { "content-type": "application/octet-stream" },
        body: new Uint8Array(audio), signal: AbortSignal.any([this.aborted.signal, AbortSignal.timeout(45_000)]),
      });
      if (!response.ok) throw new Error("Whisper local: falha de transcrição");
      const result = transcript.parse(await response.json());
      if (!this.closed && result.text.trim()) this.emit("piece", { text: result.text.trim(), final: true, alternatives: [], startMs, endMs });
    }).catch((error: unknown) => {
      if (!this.closed) this.finish("failed", error instanceof Error ? error : new Error("Whisper local: falha"));
    }).finally(() => { this.pending--; });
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
  processingLocation: { kind: "this-server" }, keyless: true, maxVocabulary: 0,
  pricing: { centsPerMinute: 0, source: "Inferência local sem cobrança por chamada; https://github.com/SYSTRAN/faster-whisper", checkedOn: "2026-12-24" },
  checkKey: (_key, options) => localHealth(options),
  async connect(_config, _key, options) {
    const baseUrl = options?.baseUrl ?? LOCAL_SPEECH_URL;
    const check = await localHealth({ baseUrl });
    if (check.result !== "not_needed") throw new TranscriberOpenError("unreachable", "Whisper local: serviço indisponível");
    return new LocalTranscription(baseUrl);
  },
};
export default piece;
