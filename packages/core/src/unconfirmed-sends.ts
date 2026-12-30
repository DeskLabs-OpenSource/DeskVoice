import { lockCall } from "./erasures";
import { createFollowUp } from "./follow-ups";
import { cancelTask, enqueueTask } from "./queue";
import type { OrgQuery } from "./types";

/**
 * O envio para fora que pode ficar sem confirmação. Antes de o pedido sair, `watchSend` põe na fila a
 * conferência dele (`settle_send`), e a linha confirmada sobrevive à queda do processo. Com o desfecho
 * conhecido, `sendSettled` a tira da fila. Sem ele, porque o destino não disse ou porque o processo
 * morreu no meio, a conferência roda e uma pessoa fica sabendo. Ela nunca envia de novo.
 */
export const SETTLE_SEND_TASK = "settle_send";
/** Bem acima do que um envio pode demorar (até três pedidos de 10 s): quem está enviando já terminou. */
export const SETTLE_SEND_AFTER_MS = 2 * 60 * 1000;

/** Devolve o id da conferência. O `payload` não leva número nem texto da mensagem. */
export const watchSend = (q: OrgQuery, watch: { callId: string | null; payload: object }, now: Date): Promise<string> =>
  enqueueTask(q, { kind: SETTLE_SEND_TASK, payload: watch.payload, ...(watch.callId !== null && { callId: watch.callId }), runAt: new Date(now.getTime() + SETTLE_SEND_AFTER_MS) });

export const sendSettled = cancelTask;

export const UNCONFIRMED_SEND_TITLE = "Conferir se a mensagem de WhatsApp da ligação saiu";
export const UNCONFIRMED_SEND_DETAILS =
  "O serviço de WhatsApp não confirmou o envio, e o sistema não repete sozinho para não mandar duas vezes. Confira na conversa se a mensagem chegou e, se não chegou, envie. O texto está na linha do tempo da ligação.";

/**
 * Abre a pendência do envio que o agente fez na ligação e que ficou sem confirmação. Uma por
 * conferência: repetir a tarefa não abre a segunda. Ligação apagada a pedido do titular não recebe
 * pendência: ela traria o número de volta.
 */
export async function openUnconfirmedSend(q: OrgQuery, watch: { taskId: string; callId: string }, now: Date): Promise<void> {
  if ((await lockCall(q, watch.callId)).erased) return;
  const first = await q.exec(`update tasks set payload = payload || '{"opened": true}'::jsonb where id = $1 and not payload ? 'opened'`, [watch.taskId]);
  if (first === 0) return;
  const call = await q.one<{ agent_id: string | null }>("select agent_id from calls where id = $1", [watch.callId]);
  if (!call) return;
  await createFollowUp(
    q,
    { callId: watch.callId, agentId: call.agent_id, title: UNCONFIRMED_SEND_TITLE, details: UNCONFIRMED_SEND_DETAILS, dueAt: now, origin: { source: "unconfirmed_send", case: "whatsapp" } },
    now,
  );
}
