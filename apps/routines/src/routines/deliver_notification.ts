import { MAX_TASK_ATTEMPTS, sendSettled, toE164, watchSend, withOrg, type NotificationAudience, type OrgQuery } from "@deskvoice/core";
import { deliver, loadAllowedWebhooks, loadWhatsAppConnector, postToWebhook, sendWhatsApp, UncertainSendError } from "@deskvoice/tools";
import { z } from "zod";
import type { Routine, RoutineDeps } from "../types";
import { recordCallerMessageResult } from "./review_call";

const payloadSchema = z.object({ notificationId: z.uuid() });

interface NotificationRow {
  id: string;
  channel: "panel" | "whatsapp" | "webhook";
  target: string | null;
  body: string;
  call_id: string | null;
  status: string;
  audience: NotificationAudience;
}

/** Fica em `notifications.error` de um aviso ENVIADO: a ressalva de como ele saiu. */
const UNVERIFIED_ADDRESS = "sent without the WhatsApp service confirming the address of the number (check-exists unavailable)";

/**
 * Fica em `notifications.error` da mensagem para quem ligou que não saiu porque o número entrou na
 * lista de não ligar entre a revisão e o envio. Sem o número: o erro vai também para a fila e o log.
 */
export const ON_DO_NOT_CALL = "not sent: the number is on the do-not-call list";

/** O que entra no lugar do número de quem ligou no texto de erro da mensagem para ele. */
export const CALLER_NUMBER_MARK = "[number]";

/**
 * O texto de erro da mensagem para quem ligou sem o número dele, nas duas formas em que um conector o
 * repete (`+5531...` e só os dígitos, como no `chatId` do WAHA). O erro vai para `notifications.error`,
 * `tasks.last_error`, o evento `task_finished` e o log; o apagamento a pedido do titular também limpa
 * os três primeiros, e isto é a defesa a mais. O aviso à equipe guarda o erro como sempre.
 */
export function withoutCallerNumber(message: string, target: string | null): string {
  if (!target) return message;
  const digits = target.replace(/\D/g, "");
  return [target, digits].filter((form) => form.length > 0).reduce((text, form) => text.split(form).join(CALLER_NUMBER_MARK), message);
}

/**
 * Lê do banco o que a entrega precisa e devolve o envio pronto, que responde uma ressalva ou
 * `null`. A chamada de rede fica fora da transação: destino lento não segura conexão do banco.
 */
async function prepare(q: OrgQuery, notification: NotificationRow, deps: RoutineDeps): Promise<() => Promise<string | null>> {
  const { channel, target } = notification;
  // O aviso de painel já está onde a tela lê; entregar é só marcar.
  if (channel === "panel") return async () => null;
  if (!target) throw new Error(`Notification ${notification.id} (${channel}) has no target`);

  if (channel === "whatsapp") {
    const connector = await loadWhatsAppConnector(q, deps.secretKey);
    if (!connector) throw new Error("WhatsApp connector is not configured (setting whatsapp.connector)");
    return async () => {
      const { addressVerified } = await sendWhatsApp(
        connector,
        { to: target, text: notification.body, callId: notification.call_id, idempotencyKey: notification.id },
        deps,
      );
      return addressVerified ? null : UNVERIFIED_ADDRESS;
    };
  }

  // Canal `webhook`: `target` é o nome de um webhook cadastrado, nunca uma URL solta.
  const hook = (await loadAllowedWebhooks(q, deps.secretKey)).find((candidate) => candidate.name === target);
  if (!hook) throw new Error(`Webhook ${JSON.stringify(target)} is not registered (setting webhooks.allowed)`);
  return async () => {
    await deliver(`Webhook ${hook.name}`, () => postToWebhook(hook, { notificationId: notification.id, callId: notification.call_id, body: notification.body }, deps, notification.id));
    return null;
  };
}

/**
 * O envio do aviso ficou sem confirmação: não é reenviado, e uma pessoa fica sabendo. A mensagem para
 * quem ligou abre a pendência na ligação; o aviso à equipe deixa outro no painel, na mesma transação.
 * Só vale para o aviso ainda em envio, então repetir não avisa duas vezes.
 */
export async function markUncertain(q: OrgQuery, notificationId: string, error: string, now: Date): Promise<void> {
  const row = await q.one<{ call_id: string | null; channel: string; target: string | null; audience: NotificationAudience }>(
    "update notifications set status = 'uncertain', error = $2 where id = $1 and status = 'sending' returning call_id, channel, target, audience",
    [notificationId, error],
  );
  if (!row) return;
  if (row.audience === "caller") {
    if (row.call_id !== null) await recordCallerMessageResult(q, row.call_id, "whatsapp_uncertain", now);
    return;
  }
  const where = row.channel === "whatsapp" ? `por WhatsApp para ${row.target}` : `ao sistema externo ${row.target}`;
  await q.exec("insert into notifications (organization_id, call_id, channel, body, status, created_at) values ($1, $2, 'panel', $3, 'sent', $4)", [
    q.organizationId,
    row.call_id,
    `Um aviso ${where} pode não ter chegado: o destino não confirmou o envio, e o sistema não repete sozinho para não mandar duas vezes. Confira se ele chegou.`,
    now,
  ]);
}

/**
 * Entrega um aviso. A falha em que é certo que nada saiu volta à fila (até `MAX_TASK_ATTEMPTS`), com a
 * mesma chave, o id do aviso; o envio sem confirmação fica `uncertain` e não volta.
 */
const routine: Routine = {
  kind: "deliver_notification",
  async run(task, deps) {
    const { notificationId } = payloadSchema.parse(task.payload);
    const notification = await withOrg(deps.db, task.organizationId, (q) =>
      q.one<NotificationRow>("select id, channel, target, body, call_id, status, audience from notifications where id = $1", [notificationId]),
    );
    if (!notification) throw new Error(`Notification ${notificationId} not found`);
    // A mensagem para quem ligou, quando a ligação caiu (desenho 2026-11-16-follow-up-da-ligacao-que-caiu,
    // seção 3.5): o resultado vai para a linha do tempo da ligação original, e a que não saiu abre a
    // pendência de reserva. "Não saiu" é a última tentativa da fila falhar: antes dela, a fila tenta de novo.
    const callerCall = notification.audience === "caller" ? notification.call_id : null;
    let watch: string | null = null;
    const mark = (status: "sent" | "failed", error: string | null): Promise<void> =>
      withOrg(deps.db, task.organizationId, async (q) => {
        if (watch !== null) await sendSettled(q, watch);
        await q.exec("update notifications set status = $2, error = $3 where id = $1", [notificationId, status, error]);
        if (callerCall === null) return;
        if (status === "sent") await recordCallerMessageResult(q, callerCall, "whatsapp_sent", deps.clock.now());
        else if (task.attempts >= MAX_TASK_ATTEMPTS) await recordCallerMessageResult(q, callerCall, "whatsapp_failed", deps.clock.now());
      });
    // Tarefa reentregue: o envio já saiu, já ficou em dúvida, ou outro processo o pediu e não disse o
    // desfecho. Nos três, não manda duas vezes; o último é resolvido pela conferência na fila (`settle_send`).
    if (["sent", "uncertain", "sending"].includes(notification.status)) return;

    // A lista de não ligar é conferida de novo na hora do envio (revisão fria da 0.50.0): a revisão
    // confere ao enfileirar, mas o número pode entrar na lista antes da entrega, ou entre uma tentativa
    // e outra. Número na lista não recebe: a mensagem fica `failed`, sem nova tentativa e sem pendência
    // (a pessoa pediu para não ser procurada), e a ligação original ganha o resultado com a frase.
    if (notification.audience === "caller" && notification.target !== null) {
      const target = notification.target;
      const blocked = await withOrg(deps.db, task.organizationId, async (q) => {
        const e164 = toE164(target) ?? target;
        if (!(await q.one("select 1 from do_not_call where organization_id = $1 and e164 = $2", [q.organizationId, e164]))) return false;
        await q.exec("update notifications set status = 'failed', error = $2 where id = $1", [notificationId, ON_DO_NOT_CALL]);
        if (callerCall !== null) await recordCallerMessageResult(q, callerCall, "whatsapp_do_not_call", deps.clock.now());
        return true;
      });
      if (blocked) return;
    }

    let note: string | null;
    try {
      const send = await withOrg(deps.db, task.organizationId, (q) => prepare(q, notification, deps));
      if (notification.channel !== "panel") {
        // A reserva e a conferência são gravadas antes de o pedido sair. De dois processos com o mesmo
        // aviso, só um passa daqui; e, se este morrer no meio, a conferência conta a alguém.
        watch = await withOrg(deps.db, task.organizationId, async (q) => {
          if ((await q.exec("update notifications set status = 'sending', error = null where id = $1 and status in ('pending', 'failed')", [notificationId])) === 0) return null;
          return watchSend(q, { callId: notification.call_id, payload: { notificationId } }, deps.clock.now());
        });
        if (watch === null) return;
      }
      note = await send();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof UncertainSendError) {
        const said = notification.audience === "caller" ? withoutCallerNumber(message, notification.target) : message;
        await withOrg(deps.db, task.organizationId, async (q) => {
          if (watch !== null) await sendSettled(q, watch);
          await markUncertain(q, notificationId, said, deps.clock.now());
        });
        return;
      }
      if (notification.audience !== "caller") {
        await mark("failed", message);
        throw error;
      }
      // Sem `cause`: o runner grava só a mensagem, mas o log pode ler a causa, e ela traz o número.
      const hidden = withoutCallerNumber(message, notification.target);
      await mark("failed", hidden);
      throw new Error(hidden);
    }
    await mark("sent", note);
  },
};

export default routine;
