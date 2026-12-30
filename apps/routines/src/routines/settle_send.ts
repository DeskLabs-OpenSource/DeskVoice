import { SETTLE_SEND_TASK, openUnconfirmedSend, withOrg } from "@deskvoice/core";
import { z } from "zod";
import type { Routine } from "../types";
import { markUncertain } from "./deliver_notification";

const payloadSchema = z.object({ notificationId: z.uuid().optional() });

/**
 * Confere o envio que ninguém deu por encerrado (`watchSend`): o destino não disse se a mensagem saiu,
 * ou o processo morreu no meio. Não envia nem consulta: deixa a dúvida à vista de uma pessoa. O envio
 * com desfecho conhecido já tirou esta tarefa da fila. Com `notificationId`, é um aviso; sem ele, a
 * mensagem que o agente mandou na ligação.
 */
const routine: Routine = {
  kind: SETTLE_SEND_TASK,
  async run(task, deps) {
    const { notificationId } = payloadSchema.parse(task.payload);
    const { callId } = task;
    await withOrg(deps.db, task.organizationId, async (q) => {
      if (notificationId !== undefined) await markUncertain(q, notificationId, "the process stopped before recording whether the message went out", deps.clock.now());
      else if (callId !== null) await openUnconfirmedSend(q, { taskId: task.id, callId }, deps.clock.now());
    });
  },
};

export default routine;
