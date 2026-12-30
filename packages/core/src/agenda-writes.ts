import { lockCall } from "./erasures";
import { recordEvent } from "./events";
import { createFollowUp } from "./follow-ups";
import { enqueueTask } from "./queue";
import type { Db, OrgQuery } from "./types";
import { withOrg, withSystem } from "./with-org";

/**
 * As escritas na agenda do CRM, gravadas antes de saírem: o único ponto de escrita de `agenda_writes`
 * (decisão [`0025`](../../../docs/decisions/0025-protocolo-com-o-deskcomm.md)). Cada operação tem a chave
 * dela, e nenhuma função daqui procura por pedido parecido: ligar de novo e pedir o mesmo é outra linha.
 */

/** A tarefa que retoma a escrita sem desfecho (`apps/routines/src/routines/settle_agenda_write.ts`). */
export const SETTLE_AGENDA_WRITE_TASK = "settle_agenda_write";

/** A primeira consulta: a operação inteira tem 10 s, e em um minuto a ligação já sabe o que ia saber. */
const FIRST_LOOKUP_MS = 60_000;
/**
 * Quantos minutos esperar depois de cada consulta: elas caem 1, 5, 15 e 60 minutos depois do envio. O
 * último número é a folga de quem fez a quarta e morreu antes de entregar à equipe.
 */
const WAIT_MINUTES = [4, 10, 45, 10];
export const AGENDA_WRITE_LOOKUPS = WAIT_MINUTES.length;
/** O CRM guarda o recibo por 24 horas. Depois disso, a ausência dele não diz nada, e não se pergunta mais. */
export const AGENDA_WRITE_EXPIRES_MS = 24 * 60 * 60 * 1000;

export type AgendaWriteTool = "crm_book_appointment" | "crm_find_and_book_appointment" | "crm_reschedule_appointment";
export type AgendaWriteOutcome = "applied" | "not_applied";
/** Por que a operação foi para a equipe sem desfecho. */
export type AgendaWriteDoubt = "no_proof" | "no_protocol" | "expired" | "crm_changed" | "suspended";

/** Grava a operação antes do envio. Se isto falhar, nada pode sair. */
export async function openAgendaWrite(
  q: OrgQuery,
  write: { idempotencyKey: string; callId: string; agentId: string | null; tool: AgendaWriteTool; crmOrigin: string; requestEnc: string },
  now: Date,
): Promise<void> {
  const firstLookup = new Date(now.getTime() + FIRST_LOOKUP_MS);
  // A tarefa antes da linha: na ligação cada consulta confirma sozinha, e a tarefa sem linha não faz
  // nada, enquanto a linha sem tarefa ninguém retomaria. Sem `callId`: a linha do tempo recebe o desfecho.
  await enqueueTask(q, { kind: SETTLE_AGENDA_WRITE_TASK, payload: { idempotencyKey: write.idempotencyKey }, runAt: firstLookup });
  await q.exec(
    `insert into agenda_writes (organization_id, idempotency_key, call_id, agent_id, tool, crm_origin, request_enc, sent_at, next_attempt_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     on conflict (organization_id, idempotency_key) do update
       set request_enc = excluded.request_enc, sent_at = excluded.sent_at, next_attempt_at = excluded.next_attempt_at,
           outcome = null, attempts = 0, handed_over_at = null`,
    [q.organizationId, write.idempotencyKey, write.callId, write.agentId, write.tool, write.crmOrigin, write.requestEnc, now, firstLookup],
  );
}

/**
 * Põe de volta na fila, na partida, a operação em aberto que ficou sem tarefa: a versão anterior, que não
 * conhece esta rotina, desiste da tarefa depois de três tentativas. Diz quantas.
 */
export async function resumeOpenAgendaWrites(db: Db): Promise<number> {
  const orphans = await withSystem(db, (q) =>
    q.many<{ organization_id: string; idempotency_key: string; next_attempt_at: Date }>(
      `select organization_id, idempotency_key, next_attempt_at from agenda_writes w
        where handed_over_at is null
          and not exists (select 1 from tasks t where t.organization_id = w.organization_id and t.kind = $1
                             and t.status in ('queued', 'running') and t.payload->>'idempotencyKey' = w.idempotency_key::text)`,
      [SETTLE_AGENDA_WRITE_TASK],
    ),
  );
  for (const { organization_id, idempotency_key, next_attempt_at } of orphans) {
    await withOrg(db, organization_id, (q) => enqueueTask(q, { kind: SETTLE_AGENDA_WRITE_TASK, payload: { idempotencyKey: idempotency_key }, runAt: next_attempt_at }));
  }
  return orphans.length;
}

/**
 * O processo da ligação soube o desfecho. A linha não sai aqui: entre isto e o `tool_result` ele ainda
 * pode morrer, e a rotina confere se a ligação chegou a registrar o que soube.
 */
export async function noteAgendaWriteOutcome(q: OrgQuery, idempotencyKey: string, outcome: AgendaWriteOutcome): Promise<void> {
  await q.exec("update agenda_writes set outcome = $2 where idempotency_key = $1", [idempotencyKey, outcome]);
}

export interface ClaimedAgendaWrite {
  idempotencyKey: string;
  callId: string;
  agentId: string | null;
  tool: AgendaWriteTool;
  crmOrigin: string;
  requestEnc: string;
  sentAt: Date;
  outcome: AgendaWriteOutcome | null;
  /** Contando esta. */
  attempts: number;
}

/**
 * Reivindica a vez de resolver a operação, e já deixa a próxima na fila, na mesma transação: quem
 * reivindicou pode morrer. `null`: não há o que fazer agora (resolvida, já com a equipe, ou a vez é de
 * outro). Dois consumidores ao mesmo tempo: o segundo espera o `update` do primeiro e não casa mais.
 */
export async function claimAgendaWrite(q: OrgQuery, idempotencyKey: string, now: Date): Promise<ClaimedAgendaWrite | null> {
  const row = await q.one<{
    call_id: string;
    agent_id: string | null;
    tool: AgendaWriteTool;
    crm_origin: string;
    request_enc: string;
    sent_at: Date;
    outcome: AgendaWriteOutcome | null;
    attempts: number;
    next_attempt_at: Date;
  }>(
    `update agenda_writes set attempts = attempts + 1,
            next_attempt_at = $2::timestamptz + make_interval(mins => coalesce(($3::int[])[attempts + 1], $4))
      where idempotency_key = $1 and handed_over_at is null and next_attempt_at <= $2
      returning call_id, agent_id, tool, crm_origin, request_enc, sent_at, outcome, attempts, next_attempt_at`,
    [idempotencyKey, now, WAIT_MINUTES, WAIT_MINUTES.at(-1)],
  );
  if (!row) return null;
  await enqueueTask(q, { kind: SETTLE_AGENDA_WRITE_TASK, payload: { idempotencyKey }, runAt: row.next_attempt_at });
  return {
    idempotencyKey,
    callId: row.call_id,
    agentId: row.agent_id,
    tool: row.tool,
    crmOrigin: row.crm_origin,
    requestEnc: row.request_enc,
    sentAt: row.sent_at,
    outcome: row.outcome,
    attempts: row.attempts,
  };
}

/**
 * A ligação registrou este desfecho no `tool_result`? Então quem estava na linha já ouviu, e a linha sai. Sem
 * desfecho na linha (a gravação dele falhou), só o `ok: true` prova: a recusa sem prova continua em aberto.
 */
export async function dropToldAgendaWrite(q: OrgQuery, write: ClaimedAgendaWrite): Promise<boolean> {
  const told = await q.one(
    `select 1 from call_events where call_id = $1 and kind = 'tool_result' and payload->'trace'->>'idempotencyKey' = $2
        and (payload->>'ok')::boolean = $3 and payload->>'outcome' is distinct from 'unknown'`,
    [write.callId, write.idempotencyKey, write.outcome !== "not_applied"],
  );
  // A marcação que achou o horário ocupado também é `not_applied`, e o `tool_result` dela é `ok: false`.
  if (!told) return false;
  await q.exec("delete from agenda_writes where idempotency_key = $1 and sent_at = $2", [write.idempotencyKey, write.sentAt]);
  return true;
}

/**
 * Fecha a operação: com prova, a linha sai; sem prova, ela fica com a equipe, sem o pedido. Nos dois
 * casos a linha do tempo recebe o desfecho e a equipe, uma pendência, porque ninguém disse à pessoa.
 * Não faz nada se outro já fechou, se a ligação enviou o pedido de novo, ou se ela foi apagada a pedido
 * do titular. A chamada é travada antes, na mesma ordem do apagamento.
 */
export async function settleAgendaWrite(
  q: OrgQuery,
  write: ClaimedAgendaWrite,
  result: { outcome: AgendaWriteOutcome; settledBy: "response" | "receipt"; appointmentId?: string } | { outcome: "unknown"; reason: AgendaWriteDoubt },
  followUp: { title: string; details: string },
  now: Date,
): Promise<boolean> {
  await lockCall(q, write.callId);
  const mine = [write.idempotencyKey, write.sentAt];
  const closed =
    result.outcome === "unknown"
      ? await q.exec("update agenda_writes set handed_over_at = $3, request_enc = null where idempotency_key = $1 and sent_at = $2 and handed_over_at is null", [...mine, now])
      : await q.exec("delete from agenda_writes where idempotency_key = $1 and sent_at = $2 and handed_over_at is null", mine);
  if (closed === 0) return false;
  const { appointmentId, ...known } = result.outcome === "unknown" ? { ...result, appointmentId: undefined } : result;
  const trace = { idempotencyKey: write.idempotencyKey, ...(appointmentId !== undefined && { appointmentId }) };
  await recordEvent(q, write.callId, "agenda_write_settled", { tool: write.tool, ...known, trace }, now);
  await createFollowUp(q, { callId: write.callId, agentId: write.agentId, ...followUp, dueAt: now, origin: { source: SETTLE_AGENDA_WRITE_TASK, case: result.outcome } }, now);
  return true;
}

/** Apaga as que foram para a equipe antes de `before`. A que ainda está em aberto nunca sai pelo prazo. */
export async function purgeAgendaWrites(q: OrgQuery, before: Date): Promise<number> {
  if (q.organizationId === "") throw new Error("purgeAgendaWrites runs inside withOrg, never withSystem: it would reach every organization");
  return q.exec("delete from agenda_writes where handed_over_at < $1", [before]);
}
