import { z } from "zod";
import type { KeyCheck, KeyCheckOptions } from "./types";

/** Destino fixo e privado, sem chave e sem URL escolhida pelo agente. */
export const LOCAL_SPEECH_URL = "http://guia-speech:8080";
export const localHealth = async (options: KeyCheckOptions = {}): Promise<KeyCheck> => {
  try {
    const response = await (options.fetch ?? fetch)(`${options.baseUrl ?? LOCAL_SPEECH_URL}/health`, {
      signal: AbortSignal.timeout(options.timeoutMs ?? 2000),
    });
    if (!response.ok) return { result: "provider_error" };
    return { result: z.object({ ready: z.literal(true) }).safeParse(await response.json()).success ? "not_needed" : "unexpected_response" };
  } catch {
    return { result: "unreachable" };
  }
};

/** Só as peças locais reais, nunca o simulado, aparecem depois que o serviço está saudável. */
export async function localPieceAvailable(piece: { id: string; keyless?: boolean; checkKey?: (key: string) => Promise<KeyCheck> }): Promise<boolean> {
  if (piece.id === "simulated") return false;
  if (!piece.keyless) return true;
  const result = await piece.checkKey?.("");
  return result?.result === "not_needed" || result?.result === "accepted";
}
