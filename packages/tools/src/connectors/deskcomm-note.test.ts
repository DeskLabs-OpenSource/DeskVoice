import { describe, expect, it } from "vitest";
import { fakeFetch, fakeLookup, type RecordedRequest } from "../../test/helpers";
import { DESKCOMM_NOTE_MAX, postCallNoteToDeskcomm } from "./deskcomm-note";
import type { WhatsAppConnector } from "./whatsapp";

const TOKEN = "token-do-conector";
const CRM = "https://crm.exemplo.com";
const CANAL = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c77";
const CONVERSA = "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f55";
const COM_CRM: WhatsAppConnector = { type: "deskcomm", url: "https://intermediario.exemplo.com/wa", token: TOKEN, crmUrl: CRM };
const NOTA = { phoneE164: "+14155550123", body: "Ligação pelo DeskVoice · recebida\n\nQuer orçamento de pintura da sala." };

const abriu = (): Response => new Response(JSON.stringify({ data: { conversation_id: CONVERSA, contact_id: "c3a4b5d6-1e2f-4a3b-8c4d-5e6f7a8b9c33" } }), { status: 200 });
const gravou = (): Response => new Response(JSON.stringify({ data: { id: "e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a55" } }), { status: 201 });

function crm(responder: (request: RecordedRequest) => Response = (request) => (request.url.endsWith("/open-with-contact") ? abriu() : gravou())) {
  return fakeFetch(responder);
}

/** Um fetch que só termina quando o prazo do `safeFetch` aborta o pedido. */
const semResposta: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
  });

describe("o resumo da ligação como nota no CRM (#330, fatia 3)", () => {
  it("abre a conversa pelo número e grava a nota nela, com o token", async () => {
    const net = crm();
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: true, status: 201 });

    const [abrir, nota] = net.requests;
    expect(abrir?.url).toBe(`${CRM}/api/v1/conversations/open-with-contact`);
    expect(abrir?.body).toEqual({ phone_number: NOTA.phoneE164 });
    expect(abrir?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(nota?.url).toBe(`${CRM}/api/v1/conversations/${CONVERSA}/notes`);
    expect(nota?.method).toBe("POST");
    expect(nota?.body).toEqual({ body: NOTA.body });
    expect(nota?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(net.requests).toHaveLength(2);
  });

  it("com um canal escolhido na tela, a conversa abre por ele", async () => {
    const net = crm();
    await postCallNoteToDeskcomm({ ...COM_CRM, channelSessionId: CANAL } as WhatsAppConnector, NOTA, { fetch: net.fetch, lookup: fakeLookup() });
    expect(net.requests[0]?.body).toEqual({ phone_number: NOTA.phoneE164, channel_session_id: CANAL });
  });

  it("corta o corpo no teto do CRM", async () => {
    const net = crm();
    await postCallNoteToDeskcomm(COM_CRM, { ...NOTA, body: "a".repeat(DESKCOMM_NOTE_MAX + 50) }, { fetch: net.fetch, lookup: fakeLookup() });
    expect((net.requests[1]?.body as { body: string }).body).toHaveLength(DESKCOMM_NOTE_MAX);
  });

  it.each<[string, WhatsAppConnector | null]>([
    ["sem conector", null],
    ["conector deskcomm sem o endereço do CRM", { type: "deskcomm", url: "https://intermediario.exemplo.com/wa", token: TOKEN }],
    ["conector webhook", { type: "webhook", url: "https://hooks.exemplo.com/aviso", token: TOKEN }],
    ["número conectado por QR Code", { type: "waha", session: "org" }],
  ])("%s: nada sai, e não há nova tentativa", async (_caso, connector) => {
    const net = crm();
    expect(await postCallNoteToDeskcomm(connector, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "no_crm", retry: false });
    expect(net.requests).toHaveLength(0);
  });

  it("o CRM recusa abrir a conversa (sem canal, contato pessoal): sem conversa, e não repete", async () => {
    const net = crm(() => new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 }));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "no_conversation", status: 404, retry: false });
    expect(net.requests).toHaveLength(1);
  });

  it("o CRM falha ao abrir a conversa (5xx): repete, porque abrir acha ou cria", async () => {
    const net = crm(() => new Response("{}", { status: 503 }));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "http", status: 503, retry: true });
  });

  it("a abertura responde 2xx fora da forma: não grava nota e não repete", async () => {
    const net = crm((request) => (request.url.endsWith("/open-with-contact") ? new Response(JSON.stringify({ data: {} }), { status: 200 }) : gravou()));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "http", status: 502, retry: false });
    expect(net.requests).toHaveLength(1);
  });

  it("a nota é recusada (4xx): não repete", async () => {
    const recusada = crm((request) => (request.url.endsWith("/open-with-contact") ? abriu() : new Response("{}", { status: 422 })));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: recusada.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "http", status: 422, retry: false });
  });

  it("o teto de escrita do token (429): repete, ao abrir a conversa e ao gravar a nota", async () => {
    const naAbertura = crm(() => new Response(JSON.stringify({ error: { code: "rate_limited" } }), { status: 429 }));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: naAbertura.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "rate_limited", status: 429, retry: true });
    const naNota = crm((request) => (request.url.endsWith("/open-with-contact") ? abriu() : new Response(JSON.stringify({ error: { code: "rate_limited" } }), { status: 429 })));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: naNota.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "rate_limited", status: 429, retry: true });
  });

  it("o canal escolhido está desligado ou fora do ar (409): repete, com o motivo próprio", async () => {
    const net = crm(() => new Response(JSON.stringify({ error: { code: "state_conflict" } }), { status: 409 }));
    expect(await postCallNoteToDeskcomm({ ...COM_CRM, channelSessionId: CANAL } as WhatsAppConnector, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "channel_unavailable", status: 409, retry: true });
    expect(net.requests).toHaveLength(1);
  });

  it("o número não tem WhatsApp (422 numero_sem_whatsapp): motivo próprio, e não repete; o 422 de número inválido continua sem conversa", async () => {
    const semWhatsapp = crm(() => new Response(JSON.stringify({ error: { code: "numero_sem_whatsapp", message: "Este número não tem WhatsApp." } }), { status: 422 }));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: semWhatsapp.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "no_whatsapp", status: 422, retry: false });
    const invalido = crm(() => new Response(JSON.stringify({ error: { code: "validation_error" } }), { status: 422 }));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: invalido.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "no_conversation", status: 422, retry: false });
  });

  it.each([500, 502, 503, 504])("a gravação da nota responde %i: incerto, e não repete, porque ela pode ter sido gravada", async (status) => {
    const net = crm((request) => (request.url.endsWith("/open-with-contact") ? abriu() : new Response("<html>Bad Gateway</html>", { status })));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "uncertain", status, retry: false });
  });

  it("a conexão cai depois de a nota sair: incerto, e não repete", async () => {
    const corta: typeof fetch = async (input) => {
      if (String(input).endsWith("/open-with-contact")) return abriu();
      throw new TypeError("fetch failed", { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });
    };
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: corta, lookup: fakeLookup() })).toEqual({ ok: false, reason: "uncertain", retry: false });
  });

  it("a resposta da nota se perde no meio da leitura: incerto, e não repete", async () => {
    const quebrada = (): Response =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"data":'));
            controller.error(new Error("terminated"));
          },
        }),
        { status: 201 },
      );
    const net = crm((request) => (request.url.endsWith("/open-with-contact") ? abriu() : quebrada()));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "uncertain", retry: false });
  });

  it("a guarda recusa o endereço antes de a nota sair: nada chegou ao CRM, e repete", async () => {
    let consultas = 0;
    // O nome resolve para um endereço público na abertura e para um interno na nota.
    const troca = async (): Promise<string[]> => (++consultas === 1 ? ["93.184.216.34"] : ["10.0.0.5"]);
    const net = crm();
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: net.fetch, lookup: troca })).toEqual({ ok: false, reason: "unreachable", retry: true });
    expect(net.requests).toHaveLength(1);
  });

  it("sem resposta ao abrir a conversa: prazo, e repete", async () => {
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: semResposta, lookup: fakeLookup(), timeoutMs: 30 })).toEqual({ ok: false, reason: "timeout", retry: true });
  });

  it("sem resposta depois de mandar a nota: resultado incerto, e não repete para não duplicar", async () => {
    const abre: typeof fetch = async (input, init) => (String(input).endsWith("/open-with-contact") ? abriu() : semResposta(input, init));
    expect(await postCallNoteToDeskcomm(COM_CRM, NOTA, { fetch: abre, lookup: fakeLookup(), timeoutMs: 30 })).toEqual({ ok: false, reason: "uncertain", retry: false });
  });

  it("endereço do CRM que não é público: nada sai, e o motivo é o endereço", async () => {
    const net = crm();
    const privado: WhatsAppConnector = { ...COM_CRM, crmUrl: "http://10.0.0.5" } as WhatsAppConnector;
    expect(await postCallNoteToDeskcomm(privado, NOTA, { fetch: net.fetch, lookup: fakeLookup() })).toEqual({ ok: false, reason: "unreachable", retry: true });
    expect(net.requests).toHaveLength(0);
  });
});
