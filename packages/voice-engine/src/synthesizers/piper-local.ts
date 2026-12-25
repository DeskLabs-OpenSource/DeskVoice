import { LOCAL_SPEECH_URL, localHealth } from "../local-speech";
import { countCharacters, speechUsageOf } from "../synthesis";
import { SynthesizerOpenError, type Speech, type SpeechEvents, type SpeechSynthesizer } from "../types";

/** Piper local, voz pt-BR Cadu. O serviço entrega PCM16 mono 8 kHz.
 * https://github.com/OHF-Voice/piper1-gpl/blob/main/docs/API_PYTHON.md
 * https://huggingface.co/rhasspy/piper-voices/tree/cf910fb59f1d79ab3b625a63993a108751c6c25d/pt/pt_BR/cadu/medium
 */
const MODEL = "piper";
const VOICE = "pt_BR-cadu-medium";
const PRICE = { centsPerThousandCharacters: 0, source: "Inferência local sem cobrança por caractere; https://github.com/OHF-Voice/piper1-gpl", checkedOn: "2026-12-24" };

class PiperSpeech implements Speech {
  private listeners = new Map<keyof SpeechEvents, Array<(...args: unknown[]) => void>>();
  private text = "";
  private spoken = 0;
  private queue = Promise.resolve();
  private state: "open" | "ending" | "done" | "cancelled" = "open";
  private abort = new AbortController();

  constructor(private readonly baseUrl: string) {}
  on<K extends keyof SpeechEvents>(event: K, handler: SpeechEvents[K]): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), handler as (...args: unknown[]) => void]);
  }
  private emit<K extends keyof SpeechEvents>(event: K, ...args: Parameters<SpeechEvents[K]>): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
  push(text: string, options?: { flush?: boolean }): void {
    if (this.state !== "open") return;
    this.text += text;
    if (options?.flush || this.text.length >= 700) this.flush();
  }
  private flush(): void {
    const text = this.text;
    this.text = "";
    if (!text.trim()) return;
    // Serializa frases, preserva ordem. Cancelar aborta o pedido e evita áudio atrasado.
    this.queue = this.queue.then(async () => {
      if (this.state === "cancelled") return;
      const characters = countCharacters(text);
      this.emit("usage", speechUsageOf(PRICE, characters));
      const response = await fetch(`${this.baseUrl}/synthesize`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }), signal: AbortSignal.any([this.abort.signal, AbortSignal.timeout(30_000)]),
      });
      if (!response.ok) throw new Error("Piper local: falha de síntese");
      const pcm = Buffer.from(await response.arrayBuffer());
      if (pcm.length === 0 || pcm.length % 2 || pcm.length > 2_000_000) throw new Error("Piper local: áudio inválido");
      if (this.abort.signal.aborted) return;
      this.emit("audio", pcm);
      this.spoken += characters;
      this.emit("spoken", this.spoken);
    }).catch((error: unknown) => {
      if (this.state === "cancelled") return;
      this.cancel();
      this.emit("error", error instanceof Error ? error : new Error("Piper local: falha"));
    });
  }
  end(): void {
    if (this.state !== "open") return;
    this.state = "ending";
    this.flush();
    void this.queue.then(() => {
      if (this.state !== "ending") return;
      this.state = "done";
      this.emit("done");
    });
  }
  cancel(): void {
    this.state = "cancelled";
    this.text = "";
    this.abort.abort();
  }
}

const piece: SpeechSynthesizer = {
  id: "piper-local", label: "Piper (local)", provider: "Piper",
  processingLocation: { kind: "this-server" }, keyless: true, defaultModel: MODEL,
  pricing: PRICE, pricingOf: (model) => model === MODEL ? PRICE : undefined,
  checkKey: (_key, options) => localHealth(options),
  async listVoices(_key, options) {
    const check = await localHealth(options);
    if (check.result !== "not_needed") return { ok: false, failure: "unreachable", status: null };
    return { ok: true, voices: [{ id: VOICE, name: "Tandi — Cadu (pt-BR)", languages: ["pt-BR"] }] };
  },
  async speak(config, _key, options) {
    if (config.voiceId !== VOICE || (config.model && config.model !== MODEL)) throw new SynthesizerOpenError("model_unavailable", "Piper: voz inexistente");
    return new PiperSpeech(options?.baseUrl ?? LOCAL_SPEECH_URL);
  },
};
export default piece;
