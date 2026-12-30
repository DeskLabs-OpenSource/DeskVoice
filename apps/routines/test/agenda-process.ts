// Um processo de verdade, para o teste matar no meio: a ligação que remarca, ou o de rotinas que retoma.
// Uso: tsx agenda-process.ts <JSON com os campos de `Input`>
import { createDb } from "@deskvoice/core";
import { autoCommitOrgQuery, loadOrgAgenda } from "@deskvoice/tools";
import { startRunner } from "../src/runner";
import settle from "../src/routines/settle_agenda_write";
import { fetchTo } from "./crm-server";

interface Input {
  role: "call" | "routines";
  now: string;
  secretKey: string;
  crm: string;
  organizationId: string;
  callId: string;
  agentId: string;
  appointmentId: string;
}

const input = JSON.parse(process.argv[2] ?? "") as Input;
const db = createDb(process.env.TEST_DATABASE_URL ?? "", process.env.TEST_SYSTEM_DATABASE_URL);
const clock = { now: () => new Date(input.now) };
const secretKey = Buffer.from(input.secretKey, "hex");
const net = { fetch: fetchTo(input.crm), lookup: async () => ["93.184.216.34"] };

if (input.role === "call") {
  const agenda = await loadOrgAgenda(autoCommitOrgQuery(db, input.organizationId), secretKey, { clock, net });
  await agenda?.reschedule({ appointmentId: input.appointmentId, startsAt: "2031-03-05T14:00:00-03:00", callId: input.callId, agentId: input.agentId });
} else {
  await startRunner({ db, clock, secretKey, ...net, routines: new Map([[settle.kind, settle]]) });
}
