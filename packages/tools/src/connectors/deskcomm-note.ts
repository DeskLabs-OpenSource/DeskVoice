import { z } from "zod";
import { safeFetch, SafeFetchTimeoutError, type SafeFetchOptions } from "../net/safe-fetch";
import type { WhatsAppConnector } from "./whatsapp";

/**
 * O resumo da ligação como nota interna na conversa do contato no DeskcommCRM (issue #330, fatia 3).
 *
 * Dois pedidos, os dois com o token `dsk_` (`mcp:write`) do conector:
 *
 * 1. `POST /api/v1/conversations/open-with-contact` com o número de quem ligou, e o canal da tela do
 *    conector quando há um. O CRM acha o contato pelo número (ou cria) e devolve a conversa. É o
 *    mesmo pedido do envio de mensagem (`sendViaDeskcomm`), e repetir não duplica. Sem canal no
 *    CRM, ou com o contato marcado como pessoal, ele recusa com 4xx: não há onde a nota caia.
 * 2. `POST /api/v1/conversations/{id}/notes` com `{ body }`. A nota interna nunca vai ao WhatsApp nem
 *    ao SMS. A rota aceita token desde melgarafael/DeskcommCRM#4142, grava a nota sem autor pessoa e
 *    registra na auditoria do CRM.
 *
 * A rota da nota não tem chave de idempotência. Por isso o resultado diz se repetir é seguro: o
 * pedido da nota que ficou sem resposta (`uncertain`) pode ter gravado, e não é repetido.
 */

/** O teto do corpo da nota no CRM (`createNoteSchema`, `body` até 4096). */
export const DESKCOMM_NOTE_MAX = 4096;

/**
 * Por que a nota não foi gravada:
 * - `no_crm`: o conector não é o `deskcomm` com o endereço do CRM. Nada é enviado;
 * - `no_conversation`: o CRM recusou abrir a conversa (sem canal, contato pessoal, número inválido);
 * - `http`: o CRM respondeu com erro (o `status` vai junto);
 * - `timeout`: o CRM não respondeu no prazo;
 * - `unreachable`: o endereço não respondeu, ou a guarda de rede o recusou;
 * - `uncertain`: o pedido da nota saiu e não teve resposta. A nota pode ter sido gravada.
 */
export type CallNoteFailure = "no_crm" | "no_conversation" | "http" | "timeout" | "unreachable" | "uncertain";

export type CallNoteResult =
  | { ok: true; status: number }
  /** `retry`: repetir não arrisca nota duplicada, e o erro pode passar sozinho. */
  | { ok: false; reason: CallNoteFailure; status?: number; retry: boolean };

const opened = z.looseObject({ data: z.looseObject({ conversation_id: z.uuid() }) });

function conversationOf(body: string): string | null {
  try {
    const parsed = opened.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data.data.conversation_id : null;
  } catch {
    return null;
  }
}

const networkFailure = (cause: unknown): "timeout" | "unreachable" => (cause instanceof SafeFetchTimeoutError ? "timeout" : "unreachable");

/** Grava `body` como nota interna na conversa de `phoneE164` no CRM do conector. Não lança. */
export async function postCallNoteToDeskcomm(connector: WhatsAppConnector | null, note: { phoneE164: string; body: string }, net: SafeFetchOptions = {}): Promise<CallNoteResult> {
  if (connector === null || connector.type !== "deskcomm" || connector.crmUrl === undefined) return { ok: false, reason: "no_crm", retry: false };
  const auth = { "Content-Type": "application/json", Authorization: `Bearer ${connector.token}` };
  const crm = (path: string): string => new URL(path, connector.crmUrl).toString();

  let conversationId: string | null;
  try {
    const response = await safeFetch(
      crm("/api/v1/conversations/open-with-contact"),
      {
        method: "POST",
        headers: auth,
        body: JSON.stringify({ phone_number: note.phoneE164, ...(connector.channelSessionId !== undefined && { channel_session_id: connector.channelSessionId }) }),
      },
      { ...net, redirect: "error" },
    );
    // 4xx é recusa do CRM: repetir dá o mesmo. 5xx pode passar.
    if (!response.ok) {
      return response.status < 500 ? { ok: false, reason: "no_conversation", status: response.status, retry: false } : { ok: false, reason: "http", status: response.status, retry: true };
    }
    conversationId = conversationOf(response.body);
  } catch (cause) {
    // Abrir a conversa acha ou cria: repetir não duplica.
    return { ok: false, reason: networkFailure(cause), retry: true };
  }
  // 2xx fora da forma: o CRM mudou o contrato, e repetir dá o mesmo.
  if (conversationId === null) return { ok: false, reason: "http", status: 502, retry: false };

  try {
    const response = await safeFetch(
      crm(`/api/v1/conversations/${conversationId}/notes`),
      { method: "POST", headers: auth, body: JSON.stringify({ body: note.body.slice(0, DESKCOMM_NOTE_MAX) }) },
      { ...net, redirect: "error" },
    );
    if (response.ok) return { ok: true, status: response.status };
    // A rota só grava depois de validar, e o 500 dela é a gravação que falhou: repetir é seguro.
    return { ok: false, reason: "http", status: response.status, retry: response.status >= 500 };
  } catch (cause) {
    // Sem resposta ao pedido da nota: ela pode ter sido gravada. Não repetir.
    if (cause instanceof SafeFetchTimeoutError) return { ok: false, reason: "uncertain", retry: false };
    return { ok: false, reason: "unreachable", retry: true };
  }
}
