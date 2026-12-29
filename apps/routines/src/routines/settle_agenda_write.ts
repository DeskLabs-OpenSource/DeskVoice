import {
  AGENDA_WRITE_EXPIRES_MS,
  AGENDA_WRITE_LOOKUPS,
  claimAgendaWrite,
  decryptSecret,
  dropToldAgendaWrite,
  organizationSuspended,
  SETTLE_AGENDA_WRITE_TASK,
  settleAgendaWrite,
  withOrg,
  type AgendaWriteDoubt,
  type AgendaWriteOutcome,
  type ClaimedAgendaWrite,
} from "@deskvoice/core";
import { ConnectorTokenUnreadableError, loadOrgAgendaReceipts } from "@deskvoice/tools";
import { z } from "zod";
import type { Routine, RoutineDeps } from "../types";

const payloadSchema = z.object({ idempotencyKey: z.uuid() });

/** O pedido como foi ao CRM: cada ferramenta tem os seus campos. */
const requestSchema = z.object({
  event_type_slug: z.string().optional(),
  starts_at: z.string().optional(),
  new_starts_at: z.string().optional(),
  dia: z.string().optional(),
  horario: z.string().optional(),
});

type Result = { outcome: AgendaWriteOutcome; settledBy: "response" | "receipt"; appointmentId?: string } | { outcome: "unknown"; reason: AgendaWriteDoubt };

const DOUBTS: Record<AgendaWriteDoubt, string> = {
  no_proof: "O CRM foi consultado algumas vezes na última hora e não informou o desfecho.",
  no_protocol: "Esta versão do CRM não tem como informar o desfecho de um pedido.",
  expired: "Passaram mais de 24 horas sem consulta, e o CRM não guarda mais o registro do pedido.",
  crm_changed: "O conector não aponta mais para o CRM que recebeu o pedido, ou o token dele não abre.",
  suspended: "A organização estava suspensa, e o CRM não foi consultado.",
};

/** O que a equipe lê: o que se sabe do pedido e o que fazer. Sai com o apagamento a pedido do titular, como toda pendência. */
export function agendaFollowUp(write: Pick<ClaimedAgendaWrite, "tool">, requested: z.infer<typeof requestSchema>, result: Result, timezone: string): { title: string; details: string } {
  const reschedule = write.tool === "crm_reschedule_appointment";
  const instant = requested.starts_at ?? requested.new_starts_at;
  const when =
    instant !== undefined
      ? new Intl.DateTimeFormat("pt-BR", { timeZone: timezone, dateStyle: "short", timeStyle: "short" }).format(new Date(instant))
      : requested.dia !== undefined
        ? `${requested.dia.split("-").reverse().join("/")}, ${requested.horario ?? ""}`
        : undefined;
  const asked = `Pedido: ${reschedule ? "remarcar" : "marcar"}${requested.event_type_slug === undefined ? "" : ` ${requested.event_type_slug}`}${when === undefined ? "" : ` para ${when}`}.`;
  if (result.outcome === "unknown") {
    return {
      title: reschedule ? "Conferir na agenda se a remarcação foi feita" : "Conferir na agenda se o horário foi marcado",
      details: `${asked} Não se sabe se o CRM gravou. ${DOUBTS[result.reason]} Procure o compromisso na agenda antes de ${reschedule ? "remarcar" : "marcar"} de novo e fale com a pessoa.`,
    };
  }
  if (result.outcome === "applied") {
    return {
      title: reschedule ? "Avisar a pessoa: a remarcação foi feita" : "Avisar a pessoa: o horário foi marcado",
      details: `${asked} O CRM confirmou que gravou, mas a ligação não recebeu essa resposta. Confira o compromisso na agenda e avise a pessoa.`,
    };
  }
  return {
    title: reschedule ? "Retornar: a remarcação não foi feita" : "Retornar: o horário não foi marcado",
    details: `${asked} O CRM informou que nada foi gravado, e a ligação não recebeu essa resposta. Fale com a pessoa e ${reschedule ? "remarque" : "marque"} de novo, se ela ainda quiser.`,
  };
}

function requestOf(write: ClaimedAgendaWrite, secretKey: Buffer): z.infer<typeof requestSchema> {
  try {
    return requestSchema.parse(JSON.parse(decryptSecret(write.requestEnc, secretKey)));
  } catch {
    // A chave da instalação mudou: a equipe ainda recebe a pendência, ligada à chamada, sem o que foi pedido.
    return {};
  }
}

/** O que se sabe agora, ou `null` se vale perguntar de novo mais tarde. Nunca envia a escrita. */
async function resultOf(write: ClaimedAgendaWrite, organizationId: string, now: Date, deps: RoutineDeps): Promise<Result | null> {
  if (write.outcome !== null) return { outcome: write.outcome, settledBy: "response" };
  if (now.getTime() - write.sentAt.getTime() >= AGENDA_WRITE_EXPIRES_MS) return { outcome: "unknown", reason: "expired" };
  if (write.attempts > AGENDA_WRITE_LOOKUPS) return { outcome: "unknown", reason: "no_proof" };
  const receipts = await withOrg(deps.db, organizationId, async (q) => {
    if (await organizationSuspended(q)) return "suspended";
    try {
      return await loadOrgAgendaReceipts(q, deps.secretKey, { ...(deps.fetch !== undefined && { fetch: deps.fetch }), ...(deps.lookup !== undefined && { lookup: deps.lookup }) });
    } catch (error) {
      if (error instanceof ConnectorTokenUnreadableError) return null;
      throw error;
    }
  });
  if (receipts === "suspended") return { outcome: "unknown", reason: "suspended" };
  if (receipts === null || receipts.origin !== write.crmOrigin) return { outcome: "unknown", reason: "crm_changed" };
  const answer = await receipts.lookup(write.idempotencyKey);
  if (answer === "no_protocol") return { outcome: "unknown", reason: "no_protocol" };
  if (answer !== "unproven") return { ...answer, settledBy: "receipt" };
  return write.attempts === AGENDA_WRITE_LOOKUPS ? { outcome: "unknown", reason: "no_proof" } : null;
}

/**
 * Retoma UMA escrita na agenda que ficou sem desfecho: a ligação caiu, o processo morreu ou a resposta se
 * perdeu (decisão 0025). A tarefa entra na fila antes do envio, e esta rotina só pergunta ao CRM pelo
 * recibo. Com prova, ou sem mais a quem perguntar, a linha do tempo recebe o desfecho e a equipe, uma
 * pendência. O que a ligação já soube e registrou só sai da tabela.
 *
 * A consulta ao CRM fica fora das transações. Morrer em qualquer ponto não perde nada: a próxima vez já
 * está na fila quando a pergunta sai.
 */
const routine: Routine = {
  kind: SETTLE_AGENDA_WRITE_TASK,
  async run(task, deps) {
    const { idempotencyKey } = payloadSchema.parse(task.payload);
    const now = deps.clock.now();
    const claimed = await withOrg(deps.db, task.organizationId, async (q) => {
      const write = await claimAgendaWrite(q, idempotencyKey, now);
      if (write === null || (write.outcome !== null && (await dropToldAgendaWrite(q, write)))) return null;
      const policy = await q.one<{ timezone: string }>("select timezone from outbound_policy where organization_id = $1", [task.organizationId]);
      return { write, timezone: policy?.timezone ?? "America/Sao_Paulo" };
    });
    if (claimed === null) return;
    const { write, timezone } = claimed;
    const result = await resultOf(write, task.organizationId, now, deps);
    if (result === null) return;
    const followUp = agendaFollowUp(write, requestOf(write, deps.secretKey), result, timezone);
    await withOrg(deps.db, task.organizationId, (q) => settleAgendaWrite(q, write, result, followUp, now));
  },
};

export default routine;
