import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { join } from "node:path";
import { encryptSecret, eraseCaller, withOrg, withSystem, SETTLE_SEND_AFTER_MS, UNCONFIRMED_SEND_TITLE, type ClaimedTask } from "@deskvoice/core";
import { runTool } from "@deskvoice/tools";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { startFakeCrm } from "../../../../packages/tools/test/fake-crm";
import { createSendWhatsApp } from "../../../../packages/tools/src/tools/send_whatsapp";
import { createFixture, t0 as callT0, type FakeContext } from "../../../../packages/tools/test/helpers";
import { createCall, createNotification, createOrganization, depsFor, eventsOf, fakeLookup, notificationsOf, openTestDbs, putSetting, secretKey, t0, task, tasksOf } from "../../test/helpers";
import deliverNotification from "./deliver_notification";
import { callerMessageUncertainTitle } from "./review_call";
import settleSend from "./settle_send";

const { app, owner } = openTestDbs();
const crm = await startFakeCrm();
afterAll(async () => {
  await crm.stop();
  await app.close();
  await owner.close();
});
beforeEach(() => crm.reset());

const CALLER = "+5531999998888";
const net = { fetch: crm.fetch, lookup: fakeLookup(), timeoutMs: 300 };
const deps = depsFor(app, net);
const putConnector = (org: string, type: "deskcomm" | "webhook") =>
  putSetting(app, org, "whatsapp.connector", { type, url: "https://wa.example.com/send", token: encryptSecret("t", secretKey), ...(type === "deskcomm" && { crmUrl: "https://crm.example.com" }) });
const followUpsOf = (org: string) =>
  withSystem(app, (q) => q.many<{ title: string; source: string; caller_e164: string | null; call_id: string }>("select title, source, caller_e164, call_id from follow_ups where organization_id = $1", [org]));
/** As conferências da organização, como a fila as entregaria na hora marcada. */
const checksOf = async (org: string): Promise<(ClaimedTask & { status: string; runAt: Date })[]> =>
  (await tasksOf(app, org)).filter((row) => row.kind === "settle_send").map((row) => ({ id: row.id, organizationId: org, callId: row.call_id, kind: row.kind, payload: row.payload, attempts: 1, status: row.status, runAt: row.run_at }));
const runPendingChecks = async (org: string): Promise<void> => {
  for (const check of await checksOf(org)) if (check.status === "queued") await settleSend.run(check, deps);
};

describe("send_whatsapp quando o serviço não confirma", () => {
  const tool = createSendWhatsApp({ ...net, secretKey: () => secretKey });
  async function onCall(label: string, type: "deskcomm" | "webhook" = "webhook"): Promise<FakeContext> {
    const ctx = await createFixture(app, label);
    await withSystem(app, (q) => q.exec("update calls set from_e164 = $2 where id = $1", [ctx.callId, CALLER]));
    await putConnector(ctx.organizationId, type);
    await putSetting(app, ctx.organizationId, "whatsapp.trust_caller_id", true, false);
    return ctx;
  }

  it.each(["cut", "silent", 500] as const)("%s: o agente diz que não sabe, e uma pessoa recebe uma pendência só", async (mode) => {
    const ctx = await onCall(`uncertain ${mode}`);
    crm.next(mode);
    const result = await runTool(tool, { text: "Seu horário é amanhã." }, ctx);

    expect(result).toMatchObject({ ok: false, outcome: "unknown" });
    expect(result.message).toMatch(/não sei se a mensagem saiu/);
    expect(result.message).toMatch(/NÃO envie de novo/);
    expect(result.message).toMatch(/a equipe vai conferir/);
    expect((await eventsOf(app, ctx.callId)).at(-1)?.payload).toMatchObject({ name: "send_whatsapp", ok: false, outcome: "unknown" });

    const [check] = await checksOf(ctx.organizationId);
    expect(check).toMatchObject({ id: crm.keys[0], status: "queued", callId: ctx.callId, runAt: new Date(callT0.getTime() + SETTLE_SEND_AFTER_MS) });
    // Nem o número nem o texto ficam na fila.
    expect(JSON.stringify(check?.payload)).not.toMatch(/99999|horário/);
    if (check) {
      await settleSend.run(check, deps);
      await settleSend.run(check, deps);
    }
    expect(await followUpsOf(ctx.organizationId)).toEqual([{ title: UNCONFIRMED_SEND_TITLE, source: "unconfirmed_send", caller_e164: CALLER, call_id: ctx.callId }]);
    expect(crm.keys).toHaveLength(1);
  });

  it("a mesma mensagem pedida de novo depois da dúvida não sai; depois da confirmação, sai: são dois envios", async () => {
    const ctx = await onCall("same text");
    crm.next("cut");
    await runTool(tool, { text: "Oi" }, ctx);
    const again = await runTool(tool, { text: "Oi" }, ctx);
    expect(again).toMatchObject({ ok: false, outcome: "unknown", message: expect.stringMatching(/^Nada foi enviado agora/) as string });
    expect(crm.sent).toEqual(["Oi"]);

    expect(await runTool(tool, { text: "Outra" }, ctx)).toMatchObject({ ok: true });
    expect(await runTool(tool, { text: "Outra" }, ctx)).toMatchObject({ ok: true });
    expect(crm.sent).toEqual(["Oi", "Outra", "Outra"]);
    expect(new Set(crm.keys).size).toBe(3);
    // Só a dúvida continua na fila.
    expect((await checksOf(ctx.organizationId)).map((check) => check.status).sort()).toEqual(["canceled", "canceled", "queued"]);
  });

  it("a mesma mensagem em dúvida numa ligação não impede o envio em outra", async () => {
    const first = await onCall("call a");
    const second = await onCall("call b");
    crm.next("cut");
    await runTool(tool, { text: "Oi" }, first);
    expect(await runTool(tool, { text: "Oi" }, second)).toMatchObject({ ok: true });
  });

  it("a dúvida gasta a vaga do teto, e outro processo conta a mesma coisa", async () => {
    const ctx = await onCall("cap");
    crm.next("cut", "cut", "cut", "cut", "cut");
    for (let n = 1; n <= 5; n++) expect(await runTool(tool, { text: `mensagem ${n}` }, ctx)).toMatchObject({ outcome: "unknown" });
    expect((await runTool(tool, { text: "mensagem 6" }, ctx)).message).toMatch(/limite de 5 mensagens/);
    // Uma ligação parada há mais de um minuto sai da memória; a conta vem do banco.
    ctx.advance(120_000);
    const other = await onCall("cap other");
    other.advance(120_000);
    await runTool(tool, { text: "abre a outra" }, other);
    expect((await runTool(tool, { text: "mensagem 7" }, ctx)).message).toMatch(/limite de 5 mensagens/);
    expect(crm.sent).toHaveLength(6);
  });

  it("recusa e conexão recusada continuam falha certa: a vaga volta, não há pendência, e pode tentar de novo", async () => {
    const ctx = await onCall("refused");
    for (let n = 1; n <= 6; n++) {
      crm.next(403);
      expect((await runTool(tool, { text: "Oi" }, ctx)).outcome).toBeUndefined();
    }
    expect(await runTool(tool, { text: "Oi" }, ctx)).toMatchObject({ ok: true });
    await runPendingChecks(ctx.organizationId);
    expect(await followUpsOf(ctx.organizationId)).toEqual([]);
  });

  it("pelo CRM, a conexão que cai depois de aceitar se resolve com o recibo: enviado, sem pendência", async () => {
    const ctx = await onCall("crm receipt", "deskcomm");
    crm.next("cut");
    expect(await runTool(tool, { text: "Oi" }, ctx)).toMatchObject({ ok: true });
    expect(crm.sent).toEqual(["Oi"]);
    expect(crm.keys[1]).toBe(crm.keys[0]);
    await runPendingChecks(ctx.organizationId);
    expect(await followUpsOf(ctx.organizationId)).toEqual([]);
  });

  it("201 com a mensagem na fila do CRM não é enviado", async () => {
    const ctx = await onCall("crm queued", "deskcomm");
    crm.state.data = { id: "m-1", status: "queued" };
    expect(await runTool(tool, { text: "Oi" }, ctx)).toMatchObject({ ok: false, outcome: "unknown" });
  });

  it("o processo para depois de o serviço aceitar e antes de registrar: a conferência já estava na fila", async () => {
    const ctx = await onCall("tool crash");
    crm.next("silent");
    const accepted = new Promise<void>((resolve) => (crm.state.onSent = resolve));
    // O envio fica pendurado, como num processo que nunca volta para gravar o desfecho.
    const abandoned = createSendWhatsApp({ ...net, timeoutMs: 60_000, secretKey: () => secretKey }).run({ text: "Oi" }, ctx);
    await accepted;
    await runPendingChecks(ctx.organizationId);
    expect(await followUpsOf(ctx.organizationId)).toHaveLength(1);
    expect(crm.keys).toHaveLength(1);
    // Solta a conexão para o teste terminar.
    crm.dropConnections();
    expect(await abandoned).toMatchObject({ outcome: "unknown" });
  });

  it("a ligação apagada a pedido do titular não ganha a pendência", async () => {
    const ctx = await onCall("erased");
    crm.next("cut");
    await runTool(tool, { text: "Oi" }, ctx);
    await withSystem(app, (q) => q.exec("update calls set status = 'completed', ended_at = $2 where id = $1", [ctx.callId, t0]));
    await withOrg(app, ctx.organizationId, (q) => eraseCaller(q, { dir: "/nonexistent", phoneE164: CALLER, now: t0 }));
    // O resumo do número e do texto também sai da fila.
    expect((await checksOf(ctx.organizationId)).map((check) => check.payload)).toEqual([{}]);
    await runPendingChecks(ctx.organizationId);
    expect(await followUpsOf(ctx.organizationId)).toEqual([]);
  });
});

describe("deliver_notification quando o serviço não confirma", () => {
  const TEAM = "+5531988887777";
  const deliver = (org: string, notificationId: string, attempts = 1) => deliverNotification.run({ ...task(org, "deliver_notification", { notificationId }), attempts }, deps);
  const rowOf = (id: string) => withSystem(app, (q) => q.one<{ status: string; error: string | null }>("select status, error from notifications where id = $1", [id]));
  const panelOf = async (org: string) => (await notificationsOf(app, org)).filter((row) => row.channel === "panel").map((row) => row.body);
  async function teamNotice(label: string, type: "deskcomm" | "webhook" = "webhook"): Promise<{ org: string; id: string }> {
    const org = await createOrganization(app, label);
    await putConnector(org, type);
    return { org, id: await createNotification(app, org, "whatsapp", TEAM) };
  }

  it.each(["cut", "silent", 502] as const)("%s: fica uncertain, a fila não repete, e o painel avisa uma vez", async (mode) => {
    const { org, id } = await teamNotice(`notice ${mode}`);
    crm.next(mode);
    // Não lança: a fila só repete a tarefa que lança.
    await deliver(org, id);
    expect((await rowOf(id))?.status).toBe("uncertain");
    await deliver(org, id, 2);
    await runPendingChecks(org);
    expect(crm.keys).toEqual([id]);
    expect(await panelOf(org)).toEqual([expect.stringContaining(`por WhatsApp para ${TEAM} pode não ter chegado`)]);
  });

  it("a conexão que cai com o CRM se resolve com o recibo e a mesma chave", async () => {
    const { org, id } = await teamNotice("notice receipt", "deskcomm");
    crm.next("cut");
    await deliver(org, id);
    expect(await rowOf(id)).toEqual({ status: "sent", error: null });
    expect(crm.keys).toEqual([id, id]);
    expect(crm.sent).toHaveLength(1);
    expect(await panelOf(org)).toEqual([]);
  });

  it.each(["queued", "failed"])("201 com status %s não vira sent nem é reenviado", async (status) => {
    const { org, id } = await teamNotice(`notice 201 ${status}`, "deskcomm");
    crm.state.data = { id: "m-1", status };
    await deliver(org, id);
    await deliver(org, id, 2);
    expect(await rowOf(id)).toEqual({ status: "uncertain", error: expect.stringContaining(`"${status}"`) as string });
    expect(crm.keys).toHaveLength(1);
  });

  it("dois consumidores com o mesmo aviso: um envio", async () => {
    const { org, id } = await teamNotice("notice race");
    crm.next("slow");
    await Promise.all([deliver(org, id), deliver(org, id)]);
    expect(crm.keys).toEqual([id]);
    expect(await rowOf(id)).toEqual({ status: "sent", error: null });
    await runPendingChecks(org);
    expect(await panelOf(org)).toEqual([]);
  });

  it("a tarefa reentregue durante o envio não mexe no aviso, nem com o conector removido no meio", async () => {
    const { org, id } = await teamNotice("notice redelivered");
    await withSystem(app, (q) => q.exec("update notifications set status = 'sending' where id = $1", [id]));
    await withSystem(app, (q) => q.exec("delete from settings where organization_id = $1", [org]));
    await deliver(org, id, 2);
    expect(await rowOf(id)).toEqual({ status: "sending", error: null });
  });

  it("falha certa pode repetir: a conferência da tentativa anterior sai da fila", async () => {
    const { org, id } = await teamNotice("notice retry");
    crm.next(403);
    await expect(deliver(org, id)).rejects.toThrow("HTTP 403");
    await runPendingChecks(org);
    expect((await rowOf(id))?.status).toBe("failed");
    await deliver(org, id, 2);
    expect(await rowOf(id)).toEqual({ status: "sent", error: null });
    expect(crm.keys).toEqual([id, id]);
  });

  it("dois avisos com o mesmo texto e o mesmo destino são dois envios", async () => {
    const { org, id } = await teamNotice("notice same text");
    const second = await createNotification(app, org, "whatsapp", TEAM);
    await deliver(org, id);
    await deliver(org, second);
    expect(crm.keys).toEqual([id, second]);
    expect(crm.sent).toHaveLength(2);
  });

  it("a mensagem para quem ligou abre a pendência na ligação e grava o resultado, sem o número no erro", async () => {
    const org = await createOrganization(app, "caller uncertain");
    await putConnector(org, "webhook");
    const callId = await createCall(app, org, t0);
    await withSystem(app, (q) => q.exec("update calls set from_e164 = $2 where id = $1", [callId, CALLER]));
    const id = await createNotification(app, org, "whatsapp", CALLER, callId);
    await withSystem(app, (q) => q.exec("update notifications set audience = 'caller' where id = $1", [id]));
    crm.next("cut");
    await deliver(org, id);
    await deliver(org, id, 2);
    expect(crm.keys).toHaveLength(1);
    expect((await eventsOf(app, callId)).filter((event) => event.kind === "drop_follow_up_result").map((event) => event.payload)).toEqual([{ action: "whatsapp_uncertain" }]);
    expect(await followUpsOf(org)).toEqual([expect.objectContaining({ title: callerMessageUncertainTitle(CALLER), call_id: callId })]);
    expect((await rowOf(id))?.error).not.toContain(CALLER.slice(1));
  });

  it("o processo morre depois de o serviço aceitar: outro processo não reenvia, e a conferência avisa", { timeout: 60_000 }, async () => {
    const { org, id } = await teamNotice("notice killed");
    crm.next("silent");
    const accepted = new Promise<void>((resolve) => (crm.state.onSent = resolve));
    const tsx = createRequire(import.meta.url).resolve("tsx");
    const child = spawn(process.execPath, ["--import", tsx, join(import.meta.dirname, "../../test/deliver-child.ts"), org, id, crm.base, secretKey.toString("hex")], { stdio: ["ignore", "inherit", "inherit"] });
    const exited = once(child, "exit");
    await Promise.race([accepted, exited.then(([code]) => Promise.reject(new Error(`the child exited early (${String(code)})`)))]);
    child.kill("SIGKILL");
    await exited;

    expect((await rowOf(id))?.status).toBe("sending");
    await deliver(org, id, 2);
    expect(crm.keys).toEqual([id]);
    await runPendingChecks(org);
    expect((await rowOf(id))?.status).toBe("uncertain");
    expect(await panelOf(org)).toHaveLength(1);
    await deliver(org, id, 3);
    expect(crm.keys).toEqual([id]);
  });
});
