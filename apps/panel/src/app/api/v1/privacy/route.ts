import { CALL_RECORDING_SETTING, CALLER_MEMORY_AGENT_SETTING, callerMemoryAgentOf, DEFAULT_CALLER_NOTES_RETENTION_DAYS, MAX_CALLER_NOTES_RETENTION_DAYS, MIN_CALLER_NOTES_RETENTION_DAYS, callerNotesRetention, MAX_TRANSCRIPT_RETENTION_DAYS, MIN_TRANSCRIPT_RETENTION_DAYS, ORG_EVENT_KINDS, TRANSCRIPT_RETENTION_SETTING, callRecordingOf, transcriptRetentionOf } from "@deskvoice/core";
import { handle } from "../../../../server/context";

const HISTORY_LIMIT = 50;
/**
 * As leituras pelo servidor MCP têm teto próprio: uma integração que consulta de minuto em minuto
 * grava centenas por dia, e não pode tirar da tela os apagamentos e as exportações. As mais recentes
 * continuam visíveis, junto com as outras, na ordem do tempo.
 */
const MCP_READ_KIND = "mcp_tool_called";
const MCP_READ_LIMIT = 20;
const OTHER_KINDS = ORG_EVENT_KINDS.filter((kind) => kind !== MCP_READ_KIND);

// Só dono ou administrador: o registro diz de quais telefones os dados foram exportados.
export const GET = handle({ configure: true }, async ({ q }) => {
  const stored = await q.one<{ value: unknown }>("select value from settings where key = $1", [TRANSCRIPT_RETENTION_SETTING]);
  const recording = await q.one<{ value: unknown }>("select value from settings where key = $1", [CALL_RECORDING_SETTING]);
  const history = await q.many(
    `(select e.id, e.at, e.kind, e.payload, u.name as "actorName"
        from organization_events e left join users u on u.id = e.actor_user_id
       where e.kind = any($1) order by e.at desc, e.id desc limit $2)
     union all
     (select e.id, e.at, e.kind, e.payload, u.name as "actorName"
        from organization_events e left join users u on u.id = e.actor_user_id
       where e.kind = $3 order by e.at desc, e.id desc limit $4)
     order by at desc, id desc`,
    [OTHER_KINDS, HISTORY_LIMIT, MCP_READ_KIND, MCP_READ_LIMIT],
  );
  const notes = await callerNotesRetention(q);
  const memory = await q.one<{ value: unknown }>("select value from settings where key = $1", [CALLER_MEMORY_AGENT_SETTING]);
  return {
    retentionDays: transcriptRetentionOf(stored?.value),
    recording: callRecordingOf(recording?.value),
    minDays: MIN_TRANSCRIPT_RETENTION_DAYS,
    maxDays: MAX_TRANSCRIPT_RETENTION_DAYS,
    // O prazo da memória (2A): o gravado, o que vale sem escolha, os limites da tela e o que está em vigor.
    notesRetention: {
      configured: notes.configured,
      days: notes.days,
      effective: notes.effective,
      defaultDays: DEFAULT_CALLER_NOTES_RETENTION_DAYS,
      minDays: MIN_CALLER_NOTES_RETENTION_DAYS,
      maxDays: MAX_CALLER_NOTES_RETENTION_DAYS,
    },
    // A memória do número no agente (4B, #272): desligada de fábrica, nas duas direções.
    callerMemoryAgent: callerMemoryAgentOf(memory?.value),
    history,
  };
});
