// A escrita na agenda que perdeu o desfecho (decisão 0025), do envio à pendência: gravada antes de sair,
// retomada por consulta em outro processo, e nunca reenviada.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { decryptSecret, encryptSecret, eraseCaller, purgeAgendaWrites, withOrg, withSystem } from "@deskvoice/core";
import { autoCommitOrgQuery, loadOrgAgenda, runTool, type ToolContext } from "@deskvoice/tools";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import agendaRemarcar from "../../../../packages/tools/src/tools/agenda_remarcar";
import { CRM, startCrm } from "../../test/crm-server";
import { createCall, createOrganization, eventsOf, fakeLookup, openTestDbs, putSetting, secretKey, t0, task, until } from "../../test/helpers";
import { startRunner } from "../runner";
import settle, { agendaFollowUp } from "./settle_agenda_write";

const { app, owner } = openTestDbs();
let crm: Awaited<ReturnType<typeof startCrm>>;
let children: ChildProcess[] = [];
beforeEach(async () => {
  crm = await startCrm();
  // A fila é uma só, e os runners daqui vivem em 2031: tudo o que os outros arquivos deixaram já venceu
  // para eles, e viria antes. Os arquivos rodam em série, então ninguém espera por essas sobras.
  await withSystem(app, (q) => q.exec("delete from tasks where run_at < '2032-01-01'"));
});
afterEach(async () => {
  for (const child of children) child.kill("SIGKILL");
  children = [];
  await crm.close();
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

const PHONE = "+5531999990000";
const STARTS_AT = "2031-03-05T14:00:00-03:00";
const minutes = (n: number): Date => new Date(t0.getTime() + n * 60_000);

interface Scene {
  organizationId: string;
  callId: string;
  agentId: string;
  appointmentId: string;
}

async function scene(label: string): Promise<Scene> {
  const organizationId = await createOrganization(app, label);
  const agentId = randomUUID();
  await withSystem(app, (q) => q.exec("insert into agents (id, organization_id, name, engine) values ($1, $2, 'Recepção', 'simulated')", [agentId, organizationId]));
  await connect(organizationId);
  return { organizationId, agentId, callId: await newCall(organizationId), appointmentId: randomUUID() };
}
async function newCall(organizationId: string): Promise<string> {
  const callId = await createCall(app, organizationId, t0);
  await withSystem(app, (q) => q.exec("update calls set from_e164 = $2 where id = $1", [callId, PHONE]));
  return callId;
}
const connect = (organizationId: string, crmUrl = CRM) =>
  putSetting(app, organizationId, "whatsapp.connector", { type: "deskcomm", url: `${CRM}/api/v1/whatsapp/send`, crmUrl, token: encryptSecret("dsk_teste", secretKey) });

/** Uma ligação neste processo. A mesma agenda serve a ligação inteira, como na de verdade. */
async function phoneCall(at: Scene, now: () => Date = () => t0) {
  const q = autoCommitOrgQuery(app, at.organizationId);
  const agenda = await loadOrgAgenda(q, secretKey, { clock: { now }, net: { fetch: crm.fetch, lookup: fakeLookup() } });
  if (!agenda) throw new Error("the organization has no agenda");
  const ctx = { organizationId: at.organizationId, callId: at.callId, agentId: at.agentId, language: "pt-BR", q, clock: { now }, agenda, say: () => undefined } as unknown as ToolContext;
  return {
    /** Só o cliente: o processo que morre antes de gravar o `tool_result`. */
    reschedule: () => agenda.reschedule({ appointmentId: at.appointmentId, startsAt: STARTS_AT, callId: at.callId, agentId: at.agentId }),
    /** A ferramenta inteira, com o `tool_result` na linha do tempo. */
    tool: () => runTool(agendaRemarcar, { appointment_id: at.appointmentId, starts_at: STARTS_AT, confirmed: true }, ctx),
  };
}

const rows = (organizationId: string) =>
  withOrg(app, organizationId, (q) =>
    q.many<{ idempotency_key: string; call_id: string; request_enc: string | null; outcome: string | null; attempts: number; next_attempt_at: Date; handed_over_at: Date | null }>(
      "select idempotency_key, call_id, request_enc, outcome, attempts, next_attempt_at, handed_over_at from agenda_writes order by sent_at, idempotency_key",
    ),
  );
const followUps = (organizationId: string) =>
  withOrg(app, organizationId, (q) => q.many<{ title: string; details: string; call_id: string; status: string; source: string }>("select title, details, call_id, status, source from follow_ups"));
const settledEvents = async (callId: string) => (await eventsOf(app, callId)).filter((event) => event.kind === "agenda_write_settled").map((event) => event.payload);
const keyOf = async (organizationId: string): Promise<string> => {
  const [row] = await rows(organizationId);
  if (!row) throw new Error("no agenda write recorded");
  return row.idempotency_key;
};
/** A rotina, na hora `now`, como a fila a chamaria. */
const resume = (organizationId: string, idempotencyKey: string, now: Date) =>
  settle.run(task(organizationId, settle.kind, { idempotencyKey }), { db: app, clock: { now: () => now }, secretKey, fetch: crm.fetch, lookup: fakeLookup() });

/** O processo de verdade, com o relógio parado em `now`. */
function processOf(role: "call" | "routines", at: Scene, now: Date): ChildProcess {
  const input = JSON.stringify({ role, now: now.toISOString(), secretKey: secretKey.toString("hex"), crm: crm.base, ...at });
  const child = spawn(process.execPath, ["--import", "tsx", path.resolve(import.meta.dirname, "../../test/agenda-process.ts"), input], { stdio: "inherit" });
  children.push(child);
  return child;
}
const killed = (child: ChildProcess): Promise<void> =>
  new Promise((resolve) => {
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });

describe("a escrita na agenda sobrevive ao processo da ligação", { timeout: 90_000 }, () => {
  it("o processo morre com o pedido no ar: outro processo pergunta pelo recibo, sem reenviar, e a equipe recebe o desfecho", async () => {
    const at = await scene("agenda-morre-depois");
    crm.state.hang = "write";
    const call = processOf("call", at, t0);
    await until(() => crm.state.writes.length === 1, "the write to reach the CRM");
    await killed(call);
    expect(await eventsOf(app, at.callId)).toEqual([]);
    const [row] = await rows(at.organizationId);
    expect(row).toMatchObject({ idempotency_key: crm.state.writes[0], call_id: at.callId, outcome: null, handed_over_at: null });

    // O processo de rotinas também morre, com a pergunta no ar.
    crm.state.hang = "receipt";
    const routines = processOf("routines", at, minutes(1));
    await until(() => crm.state.lookups.length === 1, "the first lookup");
    await killed(routines);
    expect(await followUps(at.organizationId)).toEqual([]);

    // Um terceiro, minutos depois. O relógio está na hora da segunda consulta: a tarefa que o segundo largou
    // `running` ainda não venceu, e a retomada não depende dela.
    crm.state.hang = undefined;
    const runner = await startRunner({ db: app, clock: { now: () => minutes(5) }, secretKey, schedule: () => () => undefined, fetch: crm.fetch, lookup: fakeLookup(), routines: new Map([[settle.kind, settle]]) });
    await until(async () => (await followUps(at.organizationId)).length === 1, "the follow-up");
    await runner.close();

    expect(crm.state.writes).toHaveLength(1);
    expect(await settledEvents(at.callId)).toEqual([
      { tool: "crm_reschedule_appointment", outcome: "applied", settledBy: "receipt", trace: { idempotencyKey: crm.state.writes[0], appointmentId: at.appointmentId } },
    ]);
    expect(await followUps(at.organizationId)).toMatchObject([{ title: "Avisar a pessoa: a remarcação foi feita", call_id: at.callId, status: "open", source: "settle_agenda_write" }]);
    expect(await rows(at.organizationId)).toEqual([]);
  });

  it("o processo morre depois de gravar e antes de enviar: nada chegou ao CRM, e ninguém afirma que não foi marcado", async () => {
    const at = await scene("agenda-morre-antes");
    crm.state.hang = "initialize";
    const call = processOf("call", at, t0);
    await until(() => crm.state.seen.length === 1, "the session to be opened");
    await killed(call);
    expect(crm.state.writes).toEqual([]);

    crm.state.hang = undefined;
    const key = await keyOf(at.organizationId);
    for (const minute of [1, 5, 15, 60]) await resume(at.organizationId, key, minutes(minute));
    expect(crm.state.writes).toEqual([]);
    expect(await settledEvents(at.callId)).toMatchObject([{ outcome: "unknown", reason: "no_proof" }]);
    expect(await followUps(at.organizationId)).toMatchObject([{ title: "Conferir na agenda se a remarcação foi feita" }]);
  });
});

describe("a gravação antes do envio", () => {
  it("guarda o pedido cifrado, com a chave que foi ao CRM", async () => {
    const at = await scene("agenda-cifrada");
    await (await phoneCall(at)).reschedule();
    const [row] = await rows(at.organizationId);
    expect(row?.idempotency_key).toBe(crm.state.writes[0]);
    expect(row?.request_enc).not.toContain(at.appointmentId);
    expect(JSON.parse(decryptSecret(row?.request_enc ?? "", secretKey))).toEqual({ appointment_id: at.appointmentId, new_starts_at: STARTS_AT });
  });

  it("se ela falha, o pedido não sai, e o agente diz que não foi remarcado", async () => {
    const at = await scene("agenda-sem-gravar");
    // Uma chamada que não existe no banco: a linha não entra.
    const lost = await phoneCall({ ...at, callId: randomUUID() });
    await expect(lost.reschedule()).rejects.toMatchObject({ kind: "unavailable" });
    expect(crm.state.seen).toEqual([]);
  });
});

describe("a retomada", () => {
  /** Uma ligação em que a resposta e o recibo se perderam. Devolve a chave. */
  async function uncertain(at: Scene): Promise<string> {
    crm.state.loseAnswer = true;
    crm.state.receiptDown = true;
    const result = await (await phoneCall(at)).tool();
    expect(result).toMatchObject({ ok: false, outcome: "unknown" });
    crm.state.lookups = [];
    return crm.state.writes.at(-1) ?? "";
  }

  it("o que a ligação soube e registrou não vira pendência nem consulta", async () => {
    const at = await scene("agenda-soube");
    expect(await (await phoneCall(at)).tool()).toMatchObject({ ok: true });
    await resume(at.organizationId, await keyOf(at.organizationId), minutes(1));
    expect(await rows(at.organizationId)).toEqual([]);
    expect(await followUps(at.organizationId)).toEqual([]);
    expect(await settledEvents(at.callId)).toEqual([]);
    expect(crm.state.lookups).toEqual([]);
  });

  it("nem quando a gravação do desfecho falhou: o que a ligação registrou é a prova", async () => {
    const at = await scene("agenda-desfecho-perdido");
    expect(await (await phoneCall(at)).tool()).toMatchObject({ ok: true });
    await withOrg(app, at.organizationId, (q) => q.exec("update agenda_writes set outcome = null"));
    await resume(at.organizationId, await keyOf(at.organizationId), minutes(1));
    expect([await rows(at.organizationId), await followUps(at.organizationId), crm.state.lookups]).toEqual([[], [], []]);
  });

  it("a recusa que a ligação ouviu também não", async () => {
    const at = await scene("agenda-recusa");
    crm.state.write = "not_applied";
    crm.state.loseAnswer = true;
    expect(await (await phoneCall(at)).tool()).toMatchObject({ ok: false });
    crm.state.lookups = [];
    await resume(at.organizationId, await keyOf(at.organizationId), minutes(1));
    expect([await rows(at.organizationId), await followUps(at.organizationId), crm.state.lookups]).toEqual([[], [], []]);
  });

  it("soube, e morreu antes de registrar: a equipe avisa a pessoa", async () => {
    const at = await scene("agenda-soube-e-morreu");
    await (await phoneCall(at)).reschedule();
    await resume(at.organizationId, await keyOf(at.organizationId), minutes(1));
    expect(await settledEvents(at.callId)).toMatchObject([{ outcome: "applied", settledBy: "response" }]);
    expect(await followUps(at.organizationId)).toMatchObject([{ title: "Avisar a pessoa: a remarcação foi feita" }]);
    expect(crm.state.lookups).toEqual([]);
  });

  it("depois do resultado incerto, o recibo prova: um evento, uma pendência com o pedido, e nenhuma escrita a mais", async () => {
    const at = await scene("agenda-incerta");
    const key = await uncertain(at);
    crm.state.receiptDown = false;
    await resume(at.organizationId, key, minutes(1));
    expect(await settledEvents(at.callId)).toEqual([{ tool: "crm_reschedule_appointment", outcome: "applied", settledBy: "receipt", trace: { idempotencyKey: key, appointmentId: at.appointmentId } }]);
    const [followUp] = await followUps(at.organizationId);
    expect(followUp?.details).toContain("05/03/2031, 14:00");
    expect(crm.state.writes).toEqual([key]);
  });

  it("o recibo diz que nada foi gravado: a equipe retorna para a pessoa", async () => {
    const at = await scene("agenda-nao-gravou");
    const key = await uncertain(at);
    crm.state.receiptDown = false;
    crm.state.receipts.set(key, { outcome: "not_applied", appointment: at.appointmentId });
    await resume(at.organizationId, key, minutes(1));
    expect(await settledEvents(at.callId)).toMatchObject([{ outcome: "not_applied", settledBy: "receipt" }]);
    expect(await followUps(at.organizationId)).toMatchObject([{ title: "Retornar: a remarcação não foi feita" }]);
  });

  it("consulta sem resposta: a dúvida fica, pergunta de novo em 5, 15 e 60 minutos, e então vai para a equipe", async () => {
    const at = await scene("agenda-sem-resposta");
    const key = await uncertain(at);
    for (const [minute, next] of [[1, 5], [5, 15], [15, 60]] as const) {
      await resume(at.organizationId, key, minutes(minute));
      expect(await rows(at.organizationId)).toMatchObject([{ idempotency_key: key, outcome: null, handed_over_at: null, next_attempt_at: minutes(next) }]);
      expect(await followUps(at.organizationId)).toEqual([]);
    }
    // Antes da hora não há o que fazer.
    await resume(at.organizationId, key, minutes(59));
    expect(crm.state.lookups).toEqual([key, key, key]);

    await resume(at.organizationId, key, minutes(60));
    expect(crm.state.lookups).toHaveLength(4);
    expect(await settledEvents(at.callId)).toEqual([{ tool: "crm_reschedule_appointment", outcome: "unknown", reason: "no_proof", trace: { idempotencyKey: key } }]);
    // Continua gravada como incerta, sem o pedido, e não volta a ser consultada nem a abrir pendência.
    expect(await rows(at.organizationId)).toMatchObject([{ idempotency_key: key, outcome: null, request_enc: null, handed_over_at: minutes(60) }]);
    await resume(at.organizationId, key, minutes(70));
    expect(await followUps(at.organizationId)).toHaveLength(1);
    expect(crm.state.lookups).toHaveLength(4);
    expect(crm.state.writes).toEqual([key]);
  });

  it("CRM sem o protocolo: a equipe recebe na primeira consulta, com o que se sabe", async () => {
    const at = await scene("agenda-sem-protocolo");
    crm.state.protocol = false;
    crm.state.loseAnswer = true;
    await (await phoneCall(at)).tool();
    await resume(at.organizationId, await keyOf(at.organizationId), minutes(1));
    expect(await settledEvents(at.callId)).toMatchObject([{ outcome: "unknown", reason: "no_protocol" }]);
    const [followUp] = await followUps(at.organizationId);
    expect(followUp).toMatchObject({ title: "Conferir na agenda se a remarcação foi feita", call_id: at.callId });
    expect(followUp?.details).toContain("Pedido: remarcar para 05/03/2031, 14:00.");
  });

  it("expirou (ninguém consultou em 24 horas): vai para a equipe sem perguntar", async () => {
    const at = await scene("agenda-expirada");
    const key = await uncertain(at);
    crm.state.receiptDown = false;
    await resume(at.organizationId, key, minutes(24 * 60));
    expect(crm.state.lookups).toEqual([]);
    expect(await settledEvents(at.callId)).toMatchObject([{ outcome: "unknown", reason: "expired" }]);
    expect(await followUps(at.organizationId)).toHaveLength(1);
  });

  it("o conector aponta para outro CRM: a chave não é perguntada a ele", async () => {
    const at = await scene("agenda-outro-crm");
    const key = await uncertain(at);
    await withSystem(app, (q) => q.exec("delete from settings where organization_id = $1", [at.organizationId]));
    await connect(at.organizationId, "https://outro-crm.example.com");
    await resume(at.organizationId, key, minutes(1));
    expect(crm.state.lookups).toEqual([]);
    expect(await settledEvents(at.callId)).toMatchObject([{ outcome: "unknown", reason: "crm_changed" }]);
  });

  it("organização suspensa: não fala com o CRM, e a pendência espera por ela", async () => {
    const at = await scene("agenda-suspensa");
    const key = await uncertain(at);
    await withSystem(app, (q) => q.exec("update organizations set suspended_at = $2, suspended_reason = 'teste da retomada' where id = $1", [at.organizationId, t0]));
    await resume(at.organizationId, key, minutes(1));
    expect(crm.state.lookups).toEqual([]);
    expect(await settledEvents(at.callId)).toMatchObject([{ outcome: "unknown", reason: "suspended" }]);
    expect(await followUps(at.organizationId)).toHaveLength(1);
  });

  it("a versão anterior desistiu da tarefa que não conhece: na partida seguinte, a dúvida em aberto volta à fila, uma vez só", async () => {
    const at = await scene("agenda-descida");
    await uncertain(at);
    crm.state.receiptDown = false;
    const tarefas = () => withSystem(app, (q) => q.many<{ status: string }>("select status from tasks where organization_id = $1 and kind = $2 order by created_at", [at.organizationId, settle.kind]));
    await withSystem(app, (q) => q.exec("update tasks set status = 'failed', attempts = 3 where organization_id = $1", [at.organizationId]));

    // Antes da hora da consulta: só se vê a tarefa que a partida pôs na fila.
    const start = (now: Date) => startRunner({ db: app, clock: { now: () => now }, secretKey, schedule: () => () => undefined, fetch: crm.fetch, lookup: fakeLookup(), routines: new Map([[settle.kind, settle]]) });
    await (await start(t0)).close();
    await (await start(t0)).close();
    expect(await tarefas()).toEqual([{ status: "failed" }, { status: "queued" }]);

    const runner = await start(minutes(1));
    await until(async () => (await followUps(at.organizationId)).length === 1, "the follow-up");
    await runner.close();
    expect(crm.state.writes).toHaveLength(1);
    expect(await settledEvents(at.callId)).toMatchObject([{ outcome: "applied", settledBy: "receipt" }]);
  });

  it("dois consumidores ao mesmo tempo: uma consulta, um evento e uma pendência", async () => {
    const at = await scene("agenda-dois-consumidores");
    const key = await uncertain(at);
    crm.state.receiptDown = false;
    await Promise.all(Array.from({ length: 6 }, () => resume(at.organizationId, key, minutes(1))));
    expect(crm.state.lookups).toEqual([key]);
    expect(await settledEvents(at.callId)).toHaveLength(1);
    expect(await followUps(at.organizationId)).toHaveLength(1);
  });

  it("a organização de outra não retoma nem vê a operação", async () => {
    const at = await scene("agenda-dona");
    const other = await scene("agenda-vizinha");
    const key = await uncertain(at);
    crm.state.receiptDown = false;
    await resume(other.organizationId, key, minutes(1));
    expect(crm.state.lookups).toEqual([]);
    expect(await rows(other.organizationId)).toEqual([]);
    expect(await followUps(other.organizationId)).toEqual([]);
    expect(await rows(at.organizationId)).toMatchObject([{ idempotency_key: key, attempts: 0 }]);
  });

  it("ligar de novo e pedir o mesmo é outra operação: a prova de uma não resolve a outra", async () => {
    const at = await scene("agenda-ligou-de-novo");
    crm.state.write = "lost";
    const first = await uncertain(at);
    const again = { ...at, callId: await newCall(at.organizationId) };
    crm.state.write = "applied";
    const second = await uncertain(again);
    expect(second).not.toBe(first);

    crm.state.receiptDown = false;
    await resume(at.organizationId, second, minutes(1));
    await resume(at.organizationId, first, minutes(1));
    expect(await settledEvents(again.callId)).toMatchObject([{ outcome: "applied", trace: { idempotencyKey: second } }]);
    expect(await settledEvents(at.callId)).toEqual([]);
    expect(await rows(at.organizationId)).toMatchObject([{ idempotency_key: first, call_id: at.callId, outcome: null, handed_over_at: null }]);
  });

  it("a repetição na mesma ligação é a mesma operação, e recomeça a contagem", async () => {
    const at = await scene("agenda-repetida");
    let now = t0;
    crm.state.loseAnswer = true;
    crm.state.receiptDown = true;
    const call = await phoneCall(at, () => now);
    await call.tool();
    now = minutes(3);
    crm.state.loseAnswer = false;
    expect(await call.tool()).toMatchObject({ ok: true });
    const [first, second] = crm.state.writes;
    expect(second).toBe(first);
    expect(await rows(at.organizationId)).toMatchObject([{ outcome: "applied", next_attempt_at: minutes(4) }]);
    await resume(at.organizationId, first ?? "", minutes(4));
    expect(await rows(at.organizationId)).toEqual([]);
    expect(await followUps(at.organizationId)).toEqual([]);
  });

  it("apagada a pedido do titular, a retomada não acha nada nem escreve sobre a pessoa", async () => {
    const at = await scene("agenda-apagada");
    const key = await uncertain(at);
    crm.state.receiptDown = false;
    await withSystem(app, (q) => q.exec("update calls set status = 'completed', ended_at = $2 where id = $1", [at.callId, t0]));
    await withOrg(app, at.organizationId, (q) => eraseCaller(q, { dir: "/nada", phoneE164: PHONE, now: t0 }));
    await resume(at.organizationId, key, minutes(1));
    expect([await rows(at.organizationId), await followUps(at.organizationId), crm.state.lookups]).toEqual([[], [], []]);
    expect(JSON.stringify(await eventsOf(app, at.callId))).not.toContain(key);
  });

  it("o prazo de guarda tira a que já foi para a equipe, e nunca a que está em aberto", async () => {
    const at = await scene("agenda-guarda");
    crm.state.write = "lost";
    const open = await uncertain(at);
    const handed = await uncertain({ ...at, callId: await newCall(at.organizationId) });
    crm.state.protocol = false;
    crm.state.receiptDown = false;
    await resume(at.organizationId, handed, minutes(1));
    expect(await withOrg(app, at.organizationId, (q) => purgeAgendaWrites(q, minutes(60)))).toBe(1);
    expect(await rows(at.organizationId)).toMatchObject([{ idempotency_key: open }]);
  });
});

describe("o texto da pendência", () => {
  it("diz o dia e a hora que a pessoa pediu, também no pedido por dia e hora locais", () => {
    const { title, details } = agendaFollowUp({ tool: "crm_find_and_book_appointment" }, { event_type_slug: "consulta", dia: "2031-03-05", horario: "14:00" }, { outcome: "applied", settledBy: "receipt" }, "America/Sao_Paulo");
    expect(title).toBe("Avisar a pessoa: o horário foi marcado");
    expect(details).toContain("Pedido: marcar consulta para 05/03/2031, 14:00.");
  });
});
