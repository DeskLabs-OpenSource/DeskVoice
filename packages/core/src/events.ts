import { CALL_EVENT_KINDS, ORG_EVENT_KINDS, type CallEventKind, type OrgEventKind, type OrgQuery } from "./types";

/**
 * O valor como o banco consegue guardar: em todo texto (valores e chaves), sai o `U+0000` e o
 * surrogate sozinho vira `U+FFFD`. O `jsonb` não aceita nenhum dos dois, e a coluna `text` não
 * aceita o `U+0000`. Nada mais muda: outro caractere de controle, emoji, acento e o texto literal
 * `\u0000` (seis caracteres) passam como vieram. Objeto com `toJSON` (a data) passa pelo `toJSON`,
 * como no `JSON.stringify`. O valor com ciclo volta como veio: ele nem serializa, e quem grava
 * decide o que fazer com isso.
 */
export function storableJson<T>(value: T): T {
  try {
    return clean(value, new Set()) as T;
  } catch (cause) {
    if (cause === CYCLE) return value;
    throw cause;
  }
}

const CYCLE = Symbol("cycle");

/** O surrogate sem o par: o alto sem o baixo depois, o baixo sem o alto antes (o mesmo do `toWellFormed`). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

function cleanText(text: string): string {
  return text.replaceAll("\u0000", "").replace(LONE_SURROGATE, "\uFFFD");
}

function clean(value: unknown, open: Set<object>): unknown {
  if (typeof value === "string") return cleanText(value);
  if (value === null || typeof value !== "object") return value;
  if (open.has(value)) throw CYCLE;
  open.add(value);
  try {
    if (typeof (value as { toJSON?: unknown }).toJSON === "function") return clean((value as { toJSON: () => unknown }).toJSON(), open);
    if (Array.isArray(value)) return value.map((item) => clean(item, open));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[cleanText(key)] = clean(item, open);
    return out;
  } finally {
    open.delete(value);
  }
}

/**
 * Grava um evento na linha do tempo da chamada. O gatilho do banco avisa o canal `call_events`
 * com `organization_id:call_id:id` quando a transação confirma.
 */
export async function recordEvent(q: OrgQuery, callId: string, kind: CallEventKind, payload: object, at: Date): Promise<void> {
  await recordEventWithId(q, callId, kind, payload, at);
}

/**
 * `recordEvent`, devolvendo o id do evento, para quem precisa prender algo a ele depois (a marca do
 * filtro da fala presa à fala de quem ligou).
 */
export async function recordEventWithId(q: OrgQuery, callId: string, kind: CallEventKind, payload: object, at: Date): Promise<string> {
  if (!CALL_EVENT_KINDS.includes(kind)) throw new Error(`Unknown call event kind: ${JSON.stringify(kind)}`);
  // A organização vem da própria chamada: vale igual dentro de `withOrg` e de `withSystem`, e o
  // evento nunca fica numa organização diferente da chamada.
  const inserted = await q.one<{ id: string }>(
    "insert into call_events (organization_id, call_id, at, kind, payload) select organization_id, id, $2, $3, $4 from calls where id = $1 returning id::text",
    [callId, at, kind, JSON.stringify(storableJson(payload))],
  );
  if (!inserted) throw new Error(`Call ${callId} not found in this organization: event ${kind} was not recorded`);
  return inserted.id;
}

/** Grava um evento da organização (fora de uma chamada). `actorUserId` nulo: quem fez foi uma rotina. */
export async function recordOrgEvent(q: OrgQuery, kind: OrgEventKind, payload: object, at: Date, actorUserId: string | null = null): Promise<void> {
  if (!ORG_EVENT_KINDS.includes(kind)) throw new Error(`Unknown organization event kind: ${JSON.stringify(kind)}`);
  await q.exec("insert into organization_events (organization_id, at, kind, actor_user_id, payload) values ($1, $2, $3, $4, $5)", [
    q.organizationId,
    at,
    kind,
    actorUserId,
    JSON.stringify(storableJson(payload)),
  ]);
}

/**
 * A forma expurgada da análise, como expressão SQL sobre a linha de `calls`, só com campos de
 * vocabulário fechado copiados um a um: o que não está nomeado aqui (evidência, objeções, pontos
 * fortes e fracos, próximo passo) não passa. O prazo de guarda e o apagamento a pedido do titular
 * usam a mesma forma.
 */
export const PURGED_ANALYSIS_SQL = `jsonb_build_object(
      'rubricVersion', analysis->'rubricVersion',
      'model', analysis->'model',
      'criteria', coalesce(
        (select jsonb_agg(jsonb_build_object('id', criterion->'id', 'status', criterion->'status') order by position)
           from jsonb_array_elements(analysis->'criteria') with ordinality as rubric(criterion, position)),
        '[]'::jsonb),
      'temperature', jsonb_build_object(
        'start', analysis->'temperature'->'start',
        'middle', analysis->'temperature'->'middle',
        'end', analysis->'temperature'->'end'),
      'objectionCount', jsonb_array_length(coalesce(analysis->'objections', '[]'::jsonb)),
      'purged', true)`;

const PURGE_ANALYSIS_SQL = `
  update calls set analysis = ${PURGED_ANALYSIS_SQL}
   where analysis is not null and not (analysis ? 'purged') and started_at < $1`;

/** O que fica no lugar do texto de uma fala expurgada: a linha do tempo diz que houve fala, sem a fala. */
export const PURGED_TRANSCRIPT = { purged: true } as const;

/**
 * O que fica no lugar do resumo de uma chamada cuja conversa saiu pelo prazo: a tela diz que houve
 * resumo, sem o resumo. Mesma ideia do marcador da fala, num campo de texto (`calls.summary`).
 */
export const PURGED_SUMMARY_TEXT = "[resumo apagado pelo prazo de guarda]";

/**
 * Troca o texto das falas (`transcript_user`, `transcript_agent`) gravadas antes de `before` pelo
 * marcador, e devolve quantas trocou. É um dos dois caminhos que reescrevem `call_events`; o outro é o
 * apagamento a pedido do titular (`eraseCaller`). Fala já
 * expurgada não tem mais `text`, então rodar de novo não reconta. Só dentro de `withOrg`: numa
 * transação de sistema, o mesmo `update` alcançaria todas as organizações.
 *
 * A fala que sustenta o desfecho (`calls.outcome_evidence`) é cópia da transcrição e sai junto, nas
 * chamadas começadas antes de `before`. O desfecho e a confiança ficam: não são fala de ninguém.
 *
 * A análise (`calls.analysis`) é derivada da transcrição e, nas mesmas chamadas, vira a forma
 * expurgada de `PurgedCallAnalysis`: ficam a régua, o status de cada critério, a temperatura e a
 * contagem de objeções; sai todo texto. `analysis_score` fica. A já expurgada não é reescrita.
 *
 * O motivo do pedido para parar a gravação (`calls.recording_pause_reason` e o `reason` do evento
 * `recording_paused`) é fala de quem ligou e sai junto. Fica o fato: quando parou e por quem.
 *
 * O resumo (`calls.summary`) é escrito a partir das falas e guarda frases de quem ligou ("Cliente:
 * ..."): nas chamadas começadas antes de `before`, vira `PURGED_SUMMARY_TEXT` e entra na contagem
 * devolvida, junto com as falas. O resumo de chamada apagada a pedido do titular não é tocado: ele
 * já tem o marcador do apagamento, e essa linha não volta.
 *
 * O `reason` e o `summary` de `agent_handoff` (a passagem entre agentes) também são fala resumida:
 * saem dos eventos gravados antes de `before`, ficam os agentes, e entram na contagem.
 */
export async function purgeTranscripts(q: OrgQuery, before: Date): Promise<number> {
  if (q.organizationId === "") throw new Error("purgeTranscripts runs inside withOrg, never withSystem: it would reach every organization");
  await q.exec("update calls set outcome_evidence = null where outcome_evidence is not null and started_at < $1", [before]);
  await q.exec(PURGE_ANALYSIS_SQL, [before]);
  await q.exec("update calls set recording_pause_reason = null where recording_pause_reason is not null and started_at < $1", [before]);
  await q.exec("update call_events set payload = (payload - 'reason') || '{\"reasonPurged\": true}' where kind = 'recording_paused' and payload ? 'reason' and at < $1", [before]);
  const speech = await q.exec("update call_events set payload = $2 where kind in ('transcript_user', 'transcript_agent') and payload ? 'text' and at < $1", [
    before,
    JSON.stringify(PURGED_TRANSCRIPT),
  ]);
  // O resumo e o motivo de uma passagem entre agentes são a conversa resumida pelo modelo: saem com
  // as falas, e ficam os ids e os nomes dos agentes. Entram na contagem, como o resumo da chamada.
  const handoffs = await q.exec(
    "update call_events set payload = (payload - array['reason', 'summary']) || $2::jsonb where kind = 'agent_handoff' and payload ?| array['reason', 'summary'] and at < $1",
    [before, JSON.stringify(PURGED_TRANSCRIPT)],
  );
  // A linha da chamada fica: sai só o texto do resumo, e o marcador já gravado não é reescrito nem
  // recontado numa segunda passagem.
  const summaries = await q.exec("update calls set summary = $2 where summary is not null and summary <> $2 and erased_at is null and started_at < $1", [
    before,
    PURGED_SUMMARY_TEXT,
  ]);
  return speech + handoffs + summaries;
}
