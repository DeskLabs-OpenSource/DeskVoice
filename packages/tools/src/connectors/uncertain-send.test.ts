import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { startFakeCrm } from "../../test/fake-crm";
import { startFakeWaha } from "../../test/fake-waha";
import { fakeLookup } from "../../test/helpers";
import { sendWhatsApp, UncertainSendError, type WhatsAppConnector } from "./whatsapp";

const crm = await startFakeCrm();
const waha = await startFakeWaha();
afterAll(async () => {
  await crm.stop();
  await waha.stop();
});
beforeEach(() => crm.reset());

const KEY = "8a7b6c5d-0000-4000-8000-000000000003";
const message = { to: "+14155550123", text: "Oi", idempotencyKey: KEY };
const CRM: WhatsAppConnector = { type: "deskcomm", url: "https://old.example.com/wa", token: "t", crmUrl: "https://crm.example.com" };
const WEBHOOK: WhatsAppConnector = { type: "webhook", url: "https://hook.example.com/wa", token: "t" };
const net = { fetch: crm.fetch, lookup: fakeLookup(), timeoutMs: 300 };

/** `sent`, `uncertain` ou o texto do erro que prova que nada saiu. */
const outcomeOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => "sent",
    (error: unknown) => (error instanceof UncertainSendError ? "uncertain" : `refused: ${error instanceof Error ? error.message : String(error)}`),
  );

describe("envio pelo CRM quando a resposta não vem", () => {
  it("a conexão cai depois de o CRM aceitar: a repetição com a mesma chave traz o recibo, e só uma mensagem sai", async () => {
    crm.next("cut");
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe("sent");
    expect(crm.sent).toEqual(["Oi"]);
    expect(crm.keys).toEqual([KEY, KEY]);
  });

  it("o recibo que diz que falhou não vira envio", async () => {
    crm.next("cut");
    crm.state.data = { id: "m-1", status: "failed", error_code: "waha_error", metadata: { falha_de_envio: { natureza: "transitoria" } } };
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe("uncertain");
    expect(crm.sent).toEqual(["Oi"]);
  });

  it("o CRM aceita e não responde: a chave ainda está em curso lá, e o desfecho é dúvida", async () => {
    crm.next("silent");
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe("uncertain");
    expect(crm.sent).toEqual(["Oi"]);
    expect(crm.keys).toEqual([KEY, KEY]);
  });

  it("a repetição que é recusada não apaga a dúvida do primeiro pedido", async () => {
    crm.next("cut", 403);
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe("uncertain");
  });

  it("depois de um 5xx não repete: o CRM soltou a chave", async () => {
    crm.next(500);
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe("uncertain");
    expect(crm.keys).toHaveLength(1);
  });

  it("recusa 4xx prova que nada saiu", async () => {
    crm.next(422);
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe("refused: WhatsApp connector (deskcomm) answered HTTP 422");
  });
});

describe("o status que o CRM grava no 201", () => {
  it.each(["sent", "delivered", "read"])("%s é envio", async (status) => {
    crm.state.data = { status };
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe("sent");
  });

  it.each([
    ["queued", { status: "queued" }],
    ["sending", { status: "sending" }],
    ["um status que esta versão não conhece", { status: "teleported" }],
    ["sem status", { id: "m-1" }],
    ["failed sem a marca de recusa definitiva", { status: "failed", metadata: null }],
    ["failed que o próprio CRM diz ser incerto", { status: "failed", error_code: "envio_incerto", resultado_incerto: true, metadata: { falha_de_envio: { natureza: "permanente" } } }],
    ["queued com um código de bloqueio", { status: "queued", error_code: "channel_disabled" }],
    ["failed com código de bloqueio que o CRM diz ser incerto", { status: "failed", error_code: "channel_disabled", resultado_incerto: true }],
    ["failed com a marca fora da forma", { status: "failed", metadata: { falha_de_envio: "x" } }],
  ])("%s não é envio, e não se repete", async (_label, data) => {
    crm.state.data = data;
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe("uncertain");
    expect(crm.keys).toHaveLength(1);
  });

  it("failed que o CRM marca como recusa definitiva é falha certa", async () => {
    crm.state.data = { status: "failed", error_code: "waha_422", metadata: { falha_de_envio: { natureza: "permanente" } } };
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe('refused: WhatsApp connector (deskcomm) accepted the message with status "failed" (waha_422)');
  });

  it.each(["channel_archived", "channel_disabled", "missing_phone_number", "pre_go_live", "pre_go_live_indisponivel"])("failed com %s é falha certa: o CRM barrou antes de falar com o canal", async (code) => {
    crm.state.data = { status: "failed", error_code: code, metadata: {} };
    expect(await outcomeOf(sendWhatsApp(CRM, message, net))).toBe(`refused: WhatsApp connector (deskcomm) accepted the message with status "failed" (${code})`);
  });
});

describe("conector webhook, que não promete respeitar a chave", () => {
  it.each(["cut", "silent", 500, 503] as const)("%s: dúvida, sem repetir", async (mode) => {
    crm.next(mode);
    expect(await outcomeOf(sendWhatsApp(WEBHOOK, message, net))).toBe("uncertain");
    expect(crm.keys).toEqual([KEY]);
  });

  it("conexão recusada, nome que não resolve e destino interno provam que nada saiu", async () => {
    const closed = await startFakeCrm();
    await closed.stop();
    expect(await outcomeOf(sendWhatsApp(WEBHOOK, message, { ...net, fetch: closed.fetch }))).toMatch(/^refused/);
    expect(await outcomeOf(sendWhatsApp(CRM, message, { ...net, fetch: closed.fetch }))).toMatch(/^refused/);
    const lookup = () => Promise.reject(Object.assign(new Error("no such host"), { code: "ENOTFOUND" }));
    expect(await outcomeOf(sendWhatsApp(WEBHOOK, message, { ...net, lookup }))).toMatch(/^refused/);
    expect(await outcomeOf(sendWhatsApp(WEBHOOK, message, { ...net, lookup: async () => ["10.0.0.8"] }))).toMatch(/^refused.*non-public/);
    expect(crm.keys).toEqual([]);
  });

  it("falha depois de o destino redirecionar é dúvida: ele já recebeu o pedido", async () => {
    let hops = 0;
    const fetch: typeof globalThis.fetch = async () => {
      if (hops++ === 0) return new Response(null, { status: 303, headers: { location: "https://hook.example.com/done" } });
      throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) });
    };
    expect(await outcomeOf(sendWhatsApp(WEBHOOK, message, { ...net, fetch }))).toBe("uncertain");
  });
});

describe("número conectado por QR Code (waha), que não tem como ser consultado depois", () => {
  const connector: WhatsAppConnector = { type: "waha", session: "dv_x" };
  const run = (options = waha.options) => outcomeOf(sendWhatsApp(connector, message, { waha: { ...options, timeoutMs: 300 } }));
  beforeEach(() => {
    waha.connect("dv_x", "553133330000");
    waha.contacts.set("14155550123", "14155550123@c.us");
    waha.override("POST /api/sendText", undefined);
    waha.sent.length = 0;
  });

  it.each([
    ["não responde", "hang" as const],
    ["responde 500", { status: 500, body: { message: "engine error" } }],
    ["aceita fora do contrato", { status: 201, body: "ok" }],
  ])("o sendText %s: dúvida, com um pedido só", async (_label, reply) => {
    waha.requests.length = 0;
    waha.override("POST /api/sendText", reply);
    expect(await run()).toBe("uncertain");
    expect(waha.requests.filter((request) => request.path === "/api/sendText")).toHaveLength(1);
  });

  it("recusa 4xx do sendText e falha antes dele provam que nada saiu", async () => {
    waha.override("POST /api/sendText", { status: 422, body: { message: "Session is not working" } });
    expect(await run()).toMatch(/^refused.*422/);
    const closed = await startFakeWaha();
    await closed.stop();
    expect(await run(closed.options)).toMatch(/^refused.*Could not reach WAHA/);
  });

  it("a conexão recusada só no sendText também prova", async () => {
    const real = globalThis.fetch;
    const flaky: typeof fetch = (input, init) =>
      String(input).endsWith("/api/sendText") ? Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }) })) : real(input, init);
    expect(await outcomeOf(sendWhatsApp(connector, message, { waha: { ...waha.options, fetch: flaky } }))).toMatch(/^refused/);
  });
});
