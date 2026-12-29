import { withOrg } from "@deskvoice/core";
import { z } from "zod";
import type { Routine } from "../types";

const payloadSchema = z.object({ approvalId: z.uuid() });

/**
 * Vence UM pedido de aprovação, na hora em que o prazo dele acaba: a tarefa é enfileirada junto
 * com o pedido, com `runAt = expires_at`. Cobre a chamada que caiu antes de a ferramenta vencer o
 * pedido ela mesma. O pedido já decidido não muda de situação; rodar de novo não muda nada.
 *
 * Decidido ou não, os dados da ação (`context.details`) saem aqui: serviam a quem ia decidir, e podem
 * ser texto sobre quem ligou.
 */
const routine: Routine = {
  kind: "expire_approval",
  async run(task, deps) {
    const { approvalId } = payloadSchema.parse(task.payload);
    const now = deps.clock.now();
    await withOrg(deps.db, task.organizationId, (q) =>
      q.exec(
        `update approvals set context = context - 'details',
                status = case when status = 'pending' then 'expired' else status end,
                decided_at = case when status = 'pending' then $2 else decided_at end
          where id = $1 and expires_at <= $2 and (status = 'pending' or context ? 'details')`,
        [approvalId, now],
      ),
    );
  },
};

export default routine;
