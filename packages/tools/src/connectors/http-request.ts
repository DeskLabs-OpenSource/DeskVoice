import { provenUnsent, UncertainSendError, type SafeResponse } from "../net/safe-fetch";

/**
 * O que os conectores HTTP (`deskcomm` e `webhook`) mandam: o número, o texto e, quando existe, a
 * chamada de origem.
 */
export interface HttpMessage {
  to: string;
  text: string;
  callId?: string | null;
  /**
   * Vira o header `Idempotency-Key`. Quem recebe guarda o recibo da primeira entrega e devolve o
   * mesmo para a chave repetida, em vez de mandar a mensagem duas vezes.
   */
  idempotencyKey?: string;
}

/** Corpo do POST. Os dois conectores HTTP falam o mesmo formato: é o que o operador vê no destino. */
export function connectorBody(message: HttpMessage): string {
  return JSON.stringify({ to: message.to, text: message.text, callId: message.callId ?? null });
}

/** Headers do POST: o token autentica, e a chave de repetição deixa o reenvio seguro. */
export function connectorHeaders(token: string, message: HttpMessage): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    ...(message.idempotencyKey !== undefined && { "Idempotency-Key": message.idempotencyKey }),
  };
}

/** `idempotency_conflict` e `idempotency_in_progress` do CRM: a chave já entrou lá, por um pedido anterior. */
const KEY_ALREADY_USED = /"code"\s*:\s*"idempotency_\w+"/;

/**
 * Faz o POST e separa os três desfechos. Volta com a resposta 2xx; lança `UncertainSendError` quando o
 * destino pode ter agido (prazo, conexão cortada, 5xx, chave que já está em uso lá); e lança erro comum
 * quando é certo que não agiu: o pedido não saiu, ou foi recusado com 4xx.
 */
export async function deliver(label: string, post: () => Promise<SafeResponse>): Promise<SafeResponse> {
  let response: SafeResponse;
  try {
    response = await post();
  } catch (error) {
    if (provenUnsent(error)) throw error;
    throw new UncertainSendError(`${label} did not confirm: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
  if (response.ok) return response;
  const message = `${label} answered HTTP ${response.status}`;
  if (response.status >= 500 || (response.status === 409 && KEY_ALREADY_USED.test(response.body))) throw new UncertainSendError(message);
  throw new Error(message);
}
