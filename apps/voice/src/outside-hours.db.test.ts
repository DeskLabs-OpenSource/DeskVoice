// Fora do horário de atendimento e sem caixa postal (#827), ponta a ponta: a ligação que chega pela
// operadora é atendida só para ouvir a fala de fora do horário, e desliga, sem abrir o motor de voz.
// Quando a fala toca, e quando não toca, está em `inbound.db.test.ts`.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { BUSINESS_HOURS_ENABLED_SETTING, BUSINESS_HOURS_SCHEDULE_SETTING } from "@deskvoice/core";
import { loadTools } from "@deskvoice/tools";
import type { VoiceEngine } from "@deskvoice/voice-engine";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { notificationsOf, putSetting } from "../../../packages/tools/test/helpers";
import { startVoiceServer, type VoiceServer } from "./server";
import { callOf, createAgent, createOrganization, createPhoneNumber, createTrunk, eventsOf, fakeAri, fakeClock, ledgerOf, pricedSimulatedEngine, secretKey, testSchedule, type FakeAri } from "./testing/db";
import { fakeAsterisk, waitFor, type FakeAsterisk } from "./testing/helpers";
import { outsideHoursNotice } from "./unavailable";

const { app, owner } = openTestDbs();
let scratch: string;
let server: VoiceServer | undefined;
const sockets: FakeAsterisk[] = [];

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), "deskvoice-outside-hours-"));
});
afterEach(async () => {
  for (const socket of sockets.splice(0)) socket.socket.destroy();
  await server?.close();
  server = undefined;
});
afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
  await app.close();
  await owner.close();
});

/** O processo de voz com um motor que conta quantas vezes foi aberto. */
async function voice(): Promise<{ ari: FakeAri; opened: () => number }> {
  const simulated = pricedSimulatedEngine(60);
  let opened = 0;
  const counting: VoiceEngine = {
    ...simulated,
    connect(config, apiKey, options) {
      opened += 1;
      return simulated.connect(config, apiKey, options);
    },
  };
  const ari = fakeAri();
  const timers = testSchedule();
  server = await startVoiceServer({
    db: app,
    clock: fakeClock(),
    engines: new Map([["simulated", counting]]),
    tools: await loadTools(),
    ari,
    secretKey,
    audioSocketPort: 0,
    internalPort: 0,
    webPort: 0,
    internalToken: "token-de-teste",
    trunksFile: path.join(scratch, `${randomUUID()}.conf`),
    publicIp: "203.0.113.10",
    host: "127.0.0.1",
    schedule: timers.schedule,
    resolveName: async () => ["192.0.2.53"],
    now: timers.now,
  });
  return { ari, opened: () => opened };
}

/** Uma ligação chega pelo tronco; o dialplan abre o AudioSocket com o UUID que o processo pôs no canal. */
async function ring(ari: FakeAri, trunkId: string, exten: string, channelId: string): Promise<{ callId: string; asterisk: FakeAsterisk }> {
  ari.emit({ type: "StasisStart", args: ["inbound"], channel: { id: channelId, name: `PJSIP/trunk-${trunkId}-00000001`, dialplan: { exten }, caller: { number: "31999998888" } } });
  const variable = await waitFor(() => ari.log.find((entry) => entry.startsWith(`set ${channelId} AUDIOSOCKET_UUID=`)), "AUDIOSOCKET_UUID on the channel");
  await waitFor(() => ari.log.includes(`continue ${channelId} deskvoice-audio,s`), "the channel to go to the audio context");
  const callId = variable.split("=")[1] ?? "";
  const asterisk = await fakeAsterisk(server?.audioSocketPort ?? 0);
  sockets.push(asterisk);
  asterisk.sendUuid(callId);
  return { callId, asterisk };
}

/** Tudo o que saiu para quem ligou, emendado. */
const heard = (asterisk: FakeAsterisk): Buffer => Buffer.concat(asterisk.frames.filter((frame) => frame.type === 0x10).map((frame) => frame.payload));

describe("fora do horário e sem caixa postal: a ligação pela operadora", { timeout: 120_000 }, () => {
  it("T1: atende, toca a fala de fora do horário no idioma do agente do número e desliga, sem abrir o motor nem mudar a chamada", async () => {
    const organizationId = await createOrganization(app, "outside-hours-phone");
    const agentId = await createAgent(app, organizationId, { language: "en-US", script: [{ expectUserAudio: 100_000 }] });
    const trunkId = await createTrunk(app, organizationId, { callerId: "+553133334444" });
    await createPhoneNumber(app, organizationId, trunkId, "+553133334444", agentId);
    // O relógio dos testes é sexta, 09:00 em São Paulo: a organização abre às 10h.
    await putSetting(app, organizationId, BUSINESS_HOURS_ENABLED_SETTING, true, false);
    await putSetting(app, organizationId, BUSINESS_HOURS_SCHEDULE_SETTING, { periods: [{ weekdays: [1, 2, 3, 4, 5], open: "10:00", close: "18:00" }] }, false);
    const { ari, opened } = await voice();

    const refused = await ring(ari, trunkId, "553133334444", "canal-fechado");
    // A fala inteira sai, e só então o processo fecha o áudio, que devolve o canal para ser desligado.
    await waitFor(() => refused.asterisk.closed, "the AudioSocket to close after the notice");
    const notice = await outsideHoursNotice("en");
    const audio = heard(refused.asterisk);
    expect(audio.subarray(0, notice.length).equals(notice)).toBe(true);
    expect(audio.length - notice.length).toBeLessThan(320);
    ari.emit({ type: "StasisStart", args: ["after-audio"], channel: { id: "canal-fechado" } });
    await waitFor(() => ari.log.includes("hangup canal-fechado"), "the channel to be hung up");

    expect(opened()).toBe(0);
    expect(await ledgerOf(app, refused.callId)).toEqual([]);
    expect(await callOf(app, refused.callId)).toMatchObject({ status: "refused", end_reason: "outside_hours", agent_id: agentId, to_e164: "+553133334444", ended_at: expect.any(Date) });
    expect(await eventsOf(app, refused.callId)).toEqual([
      { kind: "call_refused", payload: { reason: "outside_hours", from: "+5531999998888", to: "+553133334444", dialed: "553133334444" } },
    ]);
    expect(await notificationsOf(app, organizationId)).toMatchObject([{ channel: "panel", call_id: refused.callId }]);
  });
});
