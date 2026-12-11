import { afterAll, describe, expect, it } from "vitest";
import { withSystem, type Clock } from "@deskvoice/core";
import { openTestDbs } from "../../../packages/core/test/helpers";
import type { AriChannel } from "./ari";
import { AsteriskCalls, type ExpectedCall } from "./asterisk-transport";
import { handleInbound } from "./inbound";
import { REMOTE_ADDR_VARIABLE } from "./inbound-seen";
import type { Logger } from "./log";
import { callsOf, createAgent, createOrganization, createPhoneNumber, createTrunk, fakeAri, fakeClock, type FakeAri } from "./testing/db";

const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const NUMBER = "+553133334444";
const channel = (trunkId: string): AriChannel => ({ id: "canal-1", name: `PJSIP/trunk-${trunkId}-0000002a`, dialplan: { exten: "553133334444" }, caller: { number: "31999998888" } });

type Logged = Array<{ level: string; message: string }>;

/** Uma ligação recebida, esperando a gravação de onde ela veio, que corre por fora. */
async function receive(trunkId: string, options: { remote?: string; ari?: (ari: FakeAri) => void; clock?: Clock } = {}) {
  const ari = fakeAri();
  if (options.remote !== undefined) ari.variables[REMOTE_ADDR_VARIABLE] = options.remote;
  options.ari?.(ari);
  const clock = options.clock ?? fakeClock();
  const expected: ExpectedCall[] = [];
  const logged: Logged = [];
  const log: Logger = (level, message) => void logged.push({ level, message });
  const calls = new AsteriskCalls({ ari, db: app, clock, log });
  calls.expect = (call) => void expected.push(call);
  const background: Array<Promise<void>> = [];
  await handleInbound({ db: app, ari, clock, calls, log, background: (task) => void background.push(task) }, channel(trunkId));
  await Promise.all(background);
  return { ari, expected, logged, background };
}

async function line(label: string, options: { authMode?: "register" | "ip"; host?: string; agent?: boolean } = {}) {
  const organizationId = await createOrganization(app, label);
  const agentId = options.agent === false ? null : await createAgent(app, organizationId);
  const trunkId = await createTrunk(app, organizationId, { authMode: options.authMode ?? "register", host: options.host ?? (options.authMode === "ip" ? "203.0.113.9" : "sip.operadora.example") });
  await createPhoneNumber(app, organizationId, trunkId, NUMBER, agentId);
  return { organizationId, trunkId };
}

const seenOf = async (trunkId: string): Promise<unknown> => (await withSystem(app, (q) => q.one<{ inbound_seen: unknown }>("select inbound_seen from trunks where id = $1", [trunkId])))?.inbound_seen;

describe("de onde vieram as ligações recebidas (T3, T4)", { timeout: 120_000 }, () => {
  it("linha por registro: grava o endereço de onde a ligação veio, e a ligação segue como sempre", async () => {
    const { organizationId, trunkId } = await line("seen-register");
    const clock = fakeClock();
    const first = await receive(trunkId, { remote: "203.0.113.9:5060", clock });
    expect(first.ari.reads).toEqual([`canal-1 ${REMOTE_ADDR_VARIABLE}`]);
    expect(first.ari.log.at(-1)).toBe("continue canal-1 deskvoice-audio,s");
    expect(await seenOf(trunkId)).toEqual({ "203.0.113.9": { at: clock.now().toISOString(), calls: 1 } });

    clock.advance(60_000);
    await receive(trunkId, { remote: "203.0.113.9:5062", clock });
    await receive(trunkId, { remote: "[2001:db8::1]:5060", clock });
    expect(await seenOf(trunkId)).toEqual({ "203.0.113.9": { at: clock.now().toISOString(), calls: 2 }, "2001:db8::1": { at: clock.now().toISOString(), calls: 1 } });
    expect(await callsOf(app, organizationId)).toHaveLength(3);
  });

  it("a ligação recusada também conta: a central aceitou de lá", async () => {
    const { organizationId, trunkId } = await line("seen-refused", { agent: false });
    const { ari } = await receive(trunkId, { remote: "203.0.113.9:5060" });
    expect(ari.log).toEqual(["hangup canal-1"]);
    expect(await callsOf(app, organizationId)).toMatchObject([{ status: "refused", end_reason: "no_agent" }]);
    expect(await seenOf(trunkId)).toMatchObject({ "203.0.113.9": { calls: 1 } });
  });

  it("linha por IP: não lê nem grava nada", async () => {
    const { trunkId } = await line("seen-ip", { authMode: "ip" });
    const { ari } = await receive(trunkId, { remote: "203.0.113.9:5060" });
    expect(ari.reads).toEqual([]);
    expect(ari.log.at(-1)).toBe("continue canal-1 deskvoice-audio,s");
    expect(await seenOf(trunkId)).toEqual({});
  });

  it("endereço vazio ou ilegível: nada é gravado", async () => {
    const { trunkId } = await line("seen-empty");
    await receive(trunkId, { remote: "" });
    await receive(trunkId, { remote: "sip.operadora.example:5060" });
    expect(await seenOf(trunkId)).toEqual({});
  });

  it("a ARI que falha na leitura não muda a ligação: um aviso, e nada gravado", async () => {
    const calm = await line("seen-ari-calm");
    const broken = await line("seen-ari-broken");
    const without = await receive(calm.trunkId, { remote: "203.0.113.9:5060" });
    const failing = await receive(broken.trunkId, {
      ari: (ari) => {
        ari.getVariable = () => Promise.reject(new Error("ARI GET /channels/canal-1/variable answered 404"));
      },
    });
    expect(failing.ari.log).toEqual(without.ari.log.map((entry) => entry.replace(/AUDIOSOCKET_UUID=.*/, `AUDIOSOCKET_UUID=${failing.expected[0]?.callId}`)));
    expect(failing.expected).toMatchObject([{ channelId: "canal-1", organizationId: broken.organizationId, trunkId: broken.trunkId }]);
    expect(await callsOf(app, broken.organizationId)).toMatchObject([{ status: "ringing", to_e164: NUMBER }]);
    expect(failing.logged).toContainEqual({ level: "warn", message: "could not record where an inbound call came from" });
    expect(failing.logged.filter((entry) => entry.level === "error")).toEqual([]);
    expect(await seenOf(broken.trunkId)).toEqual({});
  });

  it("a ARI que nunca responde não segura a ligação", async () => {
    const { organizationId, trunkId } = await line("seen-ari-hangs");
    let release: (value: string) => void = () => undefined;
    const ari = fakeAri();
    ari.getVariable = () => new Promise<string>((resolve) => (release = resolve));
    const clock = fakeClock();
    const calls = new AsteriskCalls({ ari, db: app, clock, log: () => undefined });
    calls.expect = () => undefined;
    const background: Array<Promise<void>> = [];
    await handleInbound({ db: app, ari, clock, calls, log: () => undefined, background: (task) => void background.push(task) }, channel(trunkId));
    expect(ari.log.at(-1)).toBe("continue canal-1 deskvoice-audio,s");
    expect(await callsOf(app, organizationId)).toMatchObject([{ status: "ringing" }]);
    release("203.0.113.9:5060");
    await Promise.all(background);
    expect(await seenOf(trunkId)).toMatchObject({ "203.0.113.9": { calls: 1 } });
  });

  it("isolamento: a ligação na linha da organização A não escreve na linha da B, nem com o mesmo host", async () => {
    const a = await line("seen-org-a", { host: "sip.mesma.example" });
    const b = await line("seen-org-b", { host: "sip.mesma.example" });
    await receive(a.trunkId, { remote: "203.0.113.9:5060" });
    expect(await seenOf(a.trunkId)).toMatchObject({ "203.0.113.9": { calls: 1 } });
    expect(await seenOf(b.trunkId)).toEqual({});
    await receive(b.trunkId, { remote: "198.51.100.7:5060" });
    expect(Object.keys((await seenOf(a.trunkId)) as object)).toEqual(["203.0.113.9"]);
    expect(Object.keys((await seenOf(b.trunkId)) as object)).toEqual(["198.51.100.7"]);
  });

  it("duas ligações juntas não perdem contagem", async () => {
    const { trunkId } = await line("seen-together");
    await Promise.all(Array.from({ length: 5 }, () => receive(trunkId, { remote: "203.0.113.9:5060" })));
    expect(await seenOf(trunkId)).toMatchObject({ "203.0.113.9": { calls: 5 } });
  });
});
