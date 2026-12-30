import type { Clock } from "@deskvoice/core";
import { describe, expect, it } from "vitest";
import { contextoDaAgenda } from "../../test/agenda";
import { fakeLookup } from "../../test/helpers";
import { drippingPings, fakeMcp, type McpRpc, type Reply } from "../../test/mcp-server";
import { AgendaError, type AgendaErrorKind, type AgendaRefusal } from "./agenda";
import { createAgendaMarcarPedido } from "../tools/agenda_marcar_pedido";
import { createDeskcommAgendaClient, type AgendaWriteJournal, type DeskcommAgendaConfig } from "./deskcomm-agenda";

/** Terça, 17/11/2026, 12h em São Paulo. */
const AGORA = new Date("2026-11-17T15:00:00.000Z");
const CRM = "https://crm.exemplo.com";
const CHAVE = "00000000-0000-4000-8000-000000000001";
const QUEM_LIGOU = "+14155550123";
const CONTATO = "0b6f6d38-3c7e-4f7e-9d0a-1f1d6c0f5e11";
const OUTRO_CONTATO = "7c1e2a90-55d4-4b0b-8f3e-6a0d2b9c4e22";
const CONTATO_NOVO = "c3a4b5d6-1e2f-4a3b-8c4d-5e6f7a8b9c33";
const AGENTE = "2d3e4f50-6a7b-4c8d-9e0f-1a2b3c4d5e55";
const INSTALACAO = "3e4f5061-7b8c-8d9e-8f10-2b3c4d5e6f66";
const COMPROMISSO = "9a8b7c6d-5e4f-4a3b-9c2d-1e0f9a8b7c44";

/** O que o CRM devolveu de verdade em 24/11/2026 (`crm_list_event_types`), com um tipo a mais. */
const TIPOS = {
  tipos: [
    { slug: "consulta", nome: "Consulta", descricao: null, duracao_minutos: 30, onde: "Presencial", preco_padrao_cents: null, precisa_confirmacao: false },
    { slug: "visita-de-orcamento", nome: "Visita de Orçamento", descricao: null, duracao_minutos: 60, onde: "No local", preco_padrao_cents: null, precisa_confirmacao: false },
  ],
};

/** Uma agenda com três horários: um antes da janela pedida, um dentro e um depois. */
const HORARIOS = {
  horarios: [
    { inicio: "2026-11-18T12:00:00.000Z", fim: "2026-11-18T13:00:00.000Z", quando: "Qua 18/11 às 09:00" },
    { inicio: "2026-11-19T17:00:00.000Z", fim: "2026-11-19T18:00:00.000Z", quando: "Qui 19/11 às 14:00" },
    { inicio: "2026-11-21T12:00:00.000Z", fim: "2026-11-21T13:00:00.000Z", quando: "Sáb 21/11 às 09:00" },
  ],
  total_de_horarios: 3,
  ha_mais: false,
  fuso_da_regra: "America/Sao_Paulo",
  publicou_horarios: true,
  fuso_suposto: false,
  fontes_defasadas: [],
  agenda_externa_nunca_lida: false,
};

const MARCADO = {
  marcado: true,
  compromisso: { id: COMPROMISSO, starts_at: "2026-11-19T17:00:00+00:00", ends_at: "2026-11-19T18:00:00+00:00", status: "confirmed", time_zone: "America/Sao_Paulo", quando: "Qui 19/11 às 14:00" },
  aguarda_confirmacao: false,
};

/** A lista do CRM (`crm_list_appointments`): um marcado, um à espera da equipe e um desmarcado. */
const COMPROMISSOS = {
  compromissos: [
    { id: COMPROMISSO, titulo: "Consulta", inicio: "2026-11-19T17:00:00+00:00", fim: "2026-11-19T18:00:00+00:00", fuso: "America/Sao_Paulo", quando: "Qui 19/11 às 14:00", situacao: "confirmed" },
    { id: "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c66", titulo: "Consulta", inicio: "2026-11-24T12:00:00+00:00", fim: "2026-11-24T13:00:00+00:00", fuso: "America/Sao_Paulo", quando: "Ter 24/11 às 09:00", situacao: "pending" },
    { id: "2c3d4e5f-6071-4b8c-9d0e-1f2a3b4c5d77", titulo: "Consulta", inicio: "2026-11-26T12:00:00+00:00", fim: "2026-11-26T13:00:00+00:00", fuso: "America/Sao_Paulo", quando: "Qui 26/11 às 09:00", situacao: "cancelled" },
  ],
  proximo: null,
};

const contato = (id: string, phone: string | null) => ({ id, name: "Fulano", phone, email: null, tags: [], is_blocked: false, is_anonymized: false });

interface CrmFalsoOptions {
  /** A resposta de cada ferramenta; ausente, a resposta boa de cima. */
  tools?: Partial<Record<string, (args: Record<string, unknown>) => unknown>>;
  /** Quebra o protocolo numa ferramenta (HTTP de erro, prazo, `isError`). */
  quebra?: (tool: string, signal: AbortSignal | undefined) => Reply | undefined;
  /** O que vai ao lado de `content` no resultado (o `_meta`). */
  meta?: (tool: string) => Record<string, unknown> | undefined;
  /** O `X-Request-Id` de toda resposta. */
  requestId?: string;
  /** A resposta do `open-with-contact`. */
  abrir?: () => Response;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** O CRM inteiro de mentira: o `/api/mcp` pelo servidor MCP falso e a rota REST que cria o contato. */
function crmFalso(options: CrmFalsoOptions = {}) {
  const respostas: Record<string, (args: Record<string, unknown>) => unknown> = {
    crm_list_event_types: () => TIPOS,
    crm_find_free_slots: () => HORARIOS,
    crm_search_contacts: () => ({ contacts: [contato(CONTATO, QUEM_LIGOU)], cursor: null, has_more: false }),
    crm_book_appointment: () => MARCADO,
    crm_reschedule_appointment: () => ({ remarcado: true, compromisso: { ...MARCADO.compromisso, starts_at: "2026-11-20T17:00:00+00:00" } }),
    crm_list_appointments: () => COMPROMISSOS,
    crm_find_and_book_appointment: () => ({ ...MARCADO, inicio: "2026-11-19T17:00:00.000Z", dia: "2026-11-19", quando: "Qui 19/11 às 14:00", agenda_externa_nunca_lida: false }),
    ...options.tools,
  };
  const mcp = fakeMcp({
    call: (name, args) => ({ content: [{ type: "text", text: JSON.stringify(respostas[name]?.(args as Record<string, unknown>)) }], ...options.meta?.(name) }),
    ...(options.requestId !== undefined && { headers: { "x-request-id": options.requestId } }),
    override: (rpc: McpRpc, _index, signal) =>
      rpc.method !== "tools/call"
        ? undefined
        : (options.quebra?.(String(rpc.params?.name), signal) ??
          // Ferramenta que este CRM não tem: é assim que um CRM anterior ao protocolo responde.
          (respostas[String(rpc.params?.name)] === undefined ? { error: { code: -32602, message: "Tool not found" } } : undefined)),
  });
  const aberturas: { headers: Record<string, string>; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (String(input) === `${CRM}/api/v1/conversations/open-with-contact`) {
      aberturas.push({ headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) });
      return options.abrir?.() ?? json({ data: { conversation_id: "d1e2f3a4-b5c6-4d7e-8f9a-0b1c2d3e4f55", contact_id: CONTATO_NOVO } });
    }
    return mcp.fetch(input, init);
  };
  const chamadas = () =>
    mcp.requests
      .filter((request) => request.rpc.method === "tools/call")
      .map((request) => ({ tool: request.rpc.params?.name, args: request.rpc.params?.arguments, meta: request.rpc.params?._meta, headers: request.headers }));
  return { fetch, mcp, aberturas, chamadas };
}

const semGravar: AgendaWriteJournal = { open: async () => undefined, settled: async () => undefined };

function cliente(crm: ReturnType<typeof crmFalso>, config: Partial<DeskcommAgendaConfig> = {}, clock: Clock = { now: () => AGORA }) {
  return createDeskcommAgendaClient(
    { baseUrl: CRM, token: "dsk_teste", installationId: INSTALACAO, ...config },
    { clock, journal: semGravar, net: { fetch: crm.fetch, lookup: fakeLookup() }, newIdempotencyKey: () => CHAVE },
  );
}

/** Um relógio que só anda quando o teste manda: cada resposta do CRM falso "demora" o que ela quiser. */
function relogio() {
  let passed = 0;
  return {
    clock: { now: () => new Date(AGORA.getTime() + passed) } satisfies Clock,
    /** A resposta `answer`, depois de o relógio andar `ms`. */
    after: (ms: number, answer: unknown) => () => {
      passed += ms;
      return answer;
    },
  };
}

const JANELA = { serviceType: "consulta", from: "2026-11-19T00:00:00-03:00", to: "2026-11-20T00:00:00-03:00", callId: "call-1" };
const MARCAR = { serviceType: "Consulta", startsAt: "2026-11-19T14:00:00-03:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE };

/** Espera a rejeição com o tipo e o motivo certos. Resolver é o fracasso que esta fatia não deixa passar. */
async function rejeita(promise: Promise<unknown>, kind: AgendaErrorKind, refusal?: AgendaRefusal): Promise<AgendaError> {
  const error = await promise.then(
    (value) => {
      throw new Error(`resolveu, e devia rejeitar: ${JSON.stringify(value)}`);
    },
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(AgendaError);
  expect((error as AgendaError).kind).toBe(kind);
  if (refusal !== undefined) expect((error as AgendaError).refusal).toBe(refusal);
  return error as AgendaError;
}

describe("cliente da agenda do DeskcommCRM", () => {
  describe("horários livres", () => {
    it("acha o tipo pelo nome, pede os dias que cobrem a janela e devolve só os horários dentro dela", async () => {
      const crm = crmFalso();

      const agenda = await cliente(crm).freeSlots(JANELA);

      expect(agenda).toEqual({
        timezone: "America/Sao_Paulo",
        slots: [{ startsAt: "2026-11-19T17:00:00.000Z", endsAt: "2026-11-19T18:00:00.000Z" }],
        hasMore: false,
        provisional: false,
      });
      // Pede a quinta, e não os dias antes dela. O dia vem com folga, porque o fuso é o da agenda, e o filtro tira o que sobra.
      expect(crm.chamadas().map(({ tool, args }) => ({ tool, args }))).toEqual([
        { tool: "crm_list_event_types", args: {} },
        { tool: "crm_find_free_slots", args: { event_type_slug: "consulta", dia: "2026-11-18", dias_a_frente: 2, limite: 50 } },
      ]);
      expect(crm.mcp.requests.every((request) => request.url === `${CRM}/api/mcp` && request.headers.authorization === "Bearer dsk_teste")).toBe(true);
    });

    it("o nome do tipo vale sem acento e sem caixa", async () => {
      const crm = crmFalso();

      await cliente(crm).freeSlots({ ...JANELA, serviceType: "visita de orcamento" });

      expect(crm.chamadas()[1]?.args).toMatchObject({ event_type_slug: "visita-de-orcamento" });
    });

    it("tipo que a organização não tem: recusa sem consultar horário", async () => {
      const crm = crmFalso();

      await rejeita(cliente(crm).freeSlots({ ...JANELA, serviceType: "Botox" }), "refused", "unknown_service");
      expect(crm.chamadas().map(({ tool }) => tool)).toEqual(["crm_list_event_types"]);
    });

    it("agenda sem horário publicado é recusa, e não lista vazia (resposta medida num CRM de verdade)", async () => {
      const crm = crmFalso({
        tools: {
          crm_find_free_slots: () => ({ horarios: [], total_de_horarios: 0, ha_mais: false, fuso_da_regra: "America/Sao_Paulo", publicou_horarios: false, fuso_suposto: true, fontes_defasadas: [], agenda_externa_nunca_lida: false }),
        },
      });

      await rejeita(cliente(crm).freeSlots(JANELA), "refused", "not_published");
    });

    it("a recusa do CRM é traduzida, e o texto dele não sai do cliente (resposta medida num CRM de verdade)", async () => {
      const mensagem = 'Não existe atendimento chamado "consulta". Pergunte à pessoa que tipo de atendimento ela quer.';
      const crm = crmFalso({ tools: { crm_find_free_slots: () => ({ horarios: [], motivo: "tipo_desconhecido", mensagem }) } });

      const error = await rejeita(cliente(crm).freeSlots(JANELA), "refused", "unknown_service");
      expect(error.message).not.toContain("Pergunte");
    });

    it("janela que começa já: os dias a partir de agora, sem `dia`", async () => {
      const crm = crmFalso();

      await cliente(crm).freeSlots({ ...JANELA, from: AGORA.toISOString() });

      expect(crm.chamadas()[1]?.args).toEqual({ event_type_slug: "consulta", dias_a_frente: 3, limite: 50 });
    });

    it("fuso suposto ou agenda externa nunca lida: horário provisório, e a marcação seguinte é dita como a equipe confirma", async () => {
      for (const marca of [{ fuso_suposto: true }, { agenda_externa_nunca_lida: true }]) {
        const crm = crmFalso({ tools: { crm_find_free_slots: () => ({ ...HORARIOS, ...marca }) } });
        const agenda = cliente(crm);

        expect((await agenda.freeSlots(JANELA)).provisional).toBe(true);
        expect((await agenda.book(MARCAR)).awaitingConfirmation).toBe(true);
      }
    });

    it("só o mesmo horário do mesmo atendimento, conferido nesta ligação, diz que está reservado", async () => {
      const crm = crmFalso();
      const agenda = cliente(crm);
      await agenda.freeSlots(JANELA);

      expect((await agenda.book(MARCAR)).awaitingConfirmation).toBe(false);
      for (const outro of [{ callId: "call-2" }, { serviceType: "Visita de Orçamento" }, { startsAt: "2026-11-19T15:00:00-03:00" }]) {
        expect((await agenda.book({ ...MARCAR, ...outro })).awaitingConfirmation, JSON.stringify(outro)).toBe(true);
      }
    });

    it("a consulta provisória de um horário vale mais que a conferência anterior dele", async () => {
      let nuncaLida = false;
      const crm = crmFalso({ tools: { crm_find_free_slots: () => ({ ...HORARIOS, agenda_externa_nunca_lida: nuncaLida }) } });
      const agenda = cliente(crm);
      await agenda.freeSlots(JANELA);
      nuncaLida = true;
      await agenda.freeSlots(JANELA);

      expect((await agenda.book(MARCAR)).awaitingConfirmation).toBe(true);
    });

    it("ha_mais chega à ferramenta: lista cortada não é agenda cheia", async () => {
      const crm = crmFalso({ tools: { crm_find_free_slots: () => ({ ...HORARIOS, ha_mais: true }) } });

      expect((await cliente(crm).freeSlots(JANELA)).hasMore).toBe(true);
    });
  });

  // O CRM manda, num serviço com salas, uma linha por horário da grade, livre ou não, fora do `limite`
  // (`payloadDeHorarios`, CRM 1.179.0). O falso monta a resposta com os mesmos campos.
  describe("horários de um serviço com salas", () => {
    const DIA = 24 * 60 * 60 * 1000;
    /** Grade das 9h às 18h de São Paulo, a cada `passo` minutos, e o recorte que o CRM faz com `dia` e `dias_a_frente`. */
    function salas(passo: number, quantas: number) {
      const bytes: number[] = [];
      const responder = (args: Record<string, unknown>) => {
        const dias = args.dias_a_frente as number;
        const zero = args.dia === undefined ? null : Date.parse(`${String(args.dia)}T00:00:00Z`);
        const de = zero === null ? AGORA.getTime() : Math.max(zero - 14 * 3600_000, AGORA.getTime());
        const ate = zero === null ? de + dias * DIA : Math.max(de + dias * DIA, zero + 38 * 3600_000 + (dias - 1) * DIA);
        const grade: number[] = [];
        for (let dia = Date.parse("2026-11-17T12:00:00Z"); dia < ate; dia += DIA) for (let m = 0; m < 540; m += passo) if (dia + m * 60_000 >= de && dia + m * 60_000 < ate) grade.push(dia + m * 60_000);
        const livres = grade.filter((at) => zero === null || at - 3 * 3600_000 >= zero);
        // Espalhados pelos dias, como o CRM corta.
        const escolhidos = livres.length <= (args.limite as number) ? livres : livres.filter((_, i) => i % Math.ceil(livres.length / (args.limite as number)) === 0);
        const iso = (at: number) => new Date(at).toISOString();
        const resposta = {
          ...HORARIOS,
          horarios: escolhidos.map((at) => ({ dia: iso(at).slice(0, 10), inicio: iso(at), fim: iso(at + passo * 60_000), quando: "Qui 19/11 às 14:00" })),
          total_de_horarios: livres.length,
          ha_mais: livres.length > escolhidos.length,
          servico: {
            modo: "individual",
            revisao: 1,
            horarios: grade.map((at) => ({
              inicio: iso(at), fim: iso(at + passo * 60_000), disponivel: true, motivo: null, capacidade: 1, vagas: 1, duracao_minutos: passo, cobertura_verificada: true,
              lugares_livres: Array.from({ length: quantas }, (_, i) => ({ id: CONTATO, nome: `Sala ${i + 1}` })),
            })),
            reserva: "nao_executada",
          },
        };
        bytes.push(JSON.stringify(JSON.stringify(resposta)).length);
        return resposta;
      };
      return { responder, bytes };
    }
    const consultas = (crm: ReturnType<typeof crmFalso>) => crm.chamadas().filter(({ tool }) => tool === "crm_find_free_slots").map(({ args }) => args);

    it.each([
      ["um dia", "2026-11-19T00:00:00-03:00", "2026-11-20T00:00:00-03:00"],
      ["sete dias, o padrão", AGORA.toISOString(), "2026-11-24T15:00:00.000Z"],
    ])("duas salas, %s: passa de 16 KB, cabe numa resposta e traz os horários", async (_label, from, to) => {
      const { responder, bytes } = salas(30, 2);
      const crm = crmFalso({ tools: { crm_find_free_slots: responder } });

      const agenda = await cliente(crm).freeSlots({ ...JANELA, from, to });

      expect(bytes).toHaveLength(1);
      expect(bytes[0]).toBeGreaterThan(16 * 1024);
      expect(agenda.slots.length).toBeGreaterThan(17);
    });

    it("um dia com salas: todos os horários do dia pedido, e só dele", async () => {
      const crm = crmFalso({ tools: { crm_find_free_slots: salas(30, 2).responder } });

      const { slots, hasMore } = await cliente(crm).freeSlots(JANELA);

      expect(slots.map((slot) => slot.startsAt)).toEqual(Array.from({ length: 18 }, (_, i) => new Date(Date.parse("2026-11-19T12:00:00Z") + i * 30 * 60_000).toISOString()));
      expect(hasMore).toBe(false);
    });

    it("acima do teto: pede menos dias, junta os pedaços e não perde horário", async () => {
      // Três horários por dia e muitas salas: cada linha é grande, e sete dias não cabem.
      const { responder, bytes } = salas(180, 90);
      const crm = crmFalso({ tools: { crm_find_free_slots: responder } });

      const { slots, hasMore } = await cliente(crm).freeSlots({ ...JANELA, from: AGORA.toISOString(), to: "2026-11-24T15:00:00.000Z" });

      expect(bytes[0]).toBeGreaterThan(128 * 1024);
      expect(consultas(crm).length).toBeGreaterThan(2);
      // Três por dia: dois ainda na terça, seis dias inteiros e um na última manhã.
      const esperados: string[] = [];
      for (let dia = Date.parse("2026-11-17T12:00:00Z"); dia < Date.parse("2026-11-25T00:00:00Z"); dia += DIA)
        for (const h of [0, 3, 6]) if (dia + h * 3600_000 >= AGORA.getTime() && dia + h * 3600_000 < Date.parse("2026-11-24T15:00:00Z")) esperados.push(new Date(dia + h * 3600_000).toISOString());
      expect(slots.map((slot) => slot.startsAt)).toEqual(esperados);
      expect(hasMore).toBe(false);
    });

    it("período longo acima do teto: para no limite de horários e diz que há mais", async () => {
      const { responder, bytes } = salas(30, 2);
      const crm = crmFalso({ tools: { crm_find_free_slots: responder } });

      const { slots, hasMore } = await cliente(crm).freeSlots({ ...JANELA, from: AGORA.toISOString(), to: "2027-01-15T15:00:00.000Z" });

      expect(bytes[0]).toBeGreaterThan(128 * 1024);
      expect(slots.length).toBeGreaterThan(0);
      expect(hasMore).toBe(true);
      expect(consultas(crm).length).toBeLessThanOrEqual(6);
    });

    it("um pedaço seguinte falha: o que já veio vale, e a lista diz que não está completa", async () => {
      const { responder } = salas(180, 90);
      let pedidos = 0;
      const crm = crmFalso({
        tools: { crm_find_free_slots: responder },
        quebra: (tool) => (tool === "crm_find_free_slots" && (pedidos += 1) === 3 ? json({}, 502) : undefined),
      });

      const { slots, hasMore } = await cliente(crm).freeSlots({ ...JANELA, from: AGORA.toISOString(), to: "2026-11-24T15:00:00.000Z" });

      expect(slots.length).toBeGreaterThan(0);
      expect(hasMore).toBe(true);
    });

    it("nem um dia cabe: indisponível, e nunca agenda vazia", async () => {
      const crm = crmFalso({ tools: { crm_find_free_slots: salas(5, 40).responder } });

      await rejeita(cliente(crm).freeSlots(JANELA), "unavailable");
    });

    it("horário pedido ocupado num serviço com salas: a lista do dia passa de 16 KB, e as alternativas chegam", async () => {
      const { responder, bytes } = salas(30, 2);
      const crm = crmFalso({
        tools: { crm_find_and_book_appointment: () => ({ ...responder({ dia: "2026-11-19", dias_a_frente: 1, limite: 24 }), marcado: false, motivo: "horario_indisponivel", mensagem: "x" }) },
      });

      const result = await cliente(crm).bookAt({ serviceType: "Consulta", day: "2026-11-19", time: "14:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE });

      expect(bytes[0]).toBeGreaterThan(16 * 1024);
      expect(result.booked === false && result.alternatives.length > 0).toBe(true);
    });
  });

  describe("marcar", () => {
    it("acha o contato de quem ligou, marca com a chave de idempotência e devolve o compromisso", async () => {
      const crm = crmFalso();

      const marcado = await cliente(crm).book(MARCAR);

      expect(marcado).toEqual({ id: COMPROMISSO, startsAt: "2026-11-19T17:00:00+00:00", awaitingConfirmation: true, trace: { idempotencyKey: CHAVE, appointmentId: COMPROMISSO } });
      const chamadas = crm.chamadas();
      expect(chamadas.map(({ tool, args }) => ({ tool, args }))).toEqual([
        { tool: "crm_list_event_types", args: {} },
        { tool: "crm_search_contacts", args: { query: QUEM_LIGOU, limit: 50 } },
        { tool: "crm_book_appointment", args: { event_type_slug: "consulta", starts_at: MARCAR.startsAt, contact_id: CONTATO } },
      ]);
      expect(chamadas[2]?.headers["idempotency-key"]).toBe(CHAVE);
      expect(chamadas[1]?.headers).not.toHaveProperty("idempotency-key");
      expect(crm.aberturas).toEqual([]);
    });

    it("a busca casa por trecho: só o telefone igual depois de normalizado vale", async () => {
      const crm = crmFalso({
        tools: {
          crm_search_contacts: () => ({
            contacts: [contato(OUTRO_CONTATO, "+141555501234"), contato("e1f2a3b4-c5d6-4e7f-8a9b-0c1d2e3f4a66", null), contato(CONTATO, "+1 (415) 555-0123")],
            cursor: null,
            has_more: false,
          }),
        },
      });

      await cliente(crm).book(MARCAR);

      expect(crm.chamadas()[2]?.args).toMatchObject({ contact_id: CONTATO });
    });

    it("número novo: cria o contato pelo open-with-contact, no canal escolhido, e marca nele", async () => {
      const crm = crmFalso({ tools: { crm_search_contacts: () => ({ contacts: [contato(OUTRO_CONTATO, "+141555501234")], cursor: null, has_more: false }) } });
      const canal = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c77";

      await cliente(crm, { channelSessionId: canal }).book(MARCAR);

      expect(crm.aberturas).toEqual([{ headers: expect.objectContaining({ authorization: "Bearer dsk_teste" }), body: { phone_number: QUEM_LIGOU, channel_session_id: canal } }]);
      expect(crm.chamadas()[2]?.args).toMatchObject({ contact_id: CONTATO_NOVO });
    });

    it("mais de um contato com o número: não escolhe, não cria e não marca", async () => {
      const crm = crmFalso({
        tools: { crm_search_contacts: () => ({ contacts: [contato(CONTATO, QUEM_LIGOU), contato(OUTRO_CONTATO, "+1 415 555 0123")], cursor: null, has_more: false }) },
      });

      await rejeita(cliente(crm).book(MARCAR), "refused", "ambiguous_contact");
      expect(crm.chamadas().map(({ tool }) => tool)).not.toContain("crm_book_appointment");
      expect(crm.aberturas).toEqual([]);
    });

    it("trechos demais na busca: não cria um contato que pode já existir", async () => {
      const crm = crmFalso({ tools: { crm_search_contacts: () => ({ contacts: [contato(OUTRO_CONTATO, "+141555501234")], cursor: "mais", has_more: true }) } });

      await rejeita(cliente(crm).book(MARCAR), "refused", "ambiguous_contact");
      expect(crm.chamadas().filter(({ tool }) => tool === "crm_search_contacts")).toHaveLength(3);
      expect(crm.aberturas).toEqual([]);
    });

    it("aguarda_confirmacao: a reserva chega como \"a equipe confirma\"", async () => {
      const crm = crmFalso({ tools: { crm_book_appointment: () => ({ ...MARCADO, compromisso: { ...MARCADO.compromisso, status: "pending" }, aguarda_confirmacao: true }) } });

      expect((await cliente(crm).book(MARCAR)).awaitingConfirmation).toBe(true);
    });

    it("o contato não abre: nada é marcado, e a falha é de antes da escrita", async () => {
      const crm = crmFalso({ tools: { crm_search_contacts: () => ({ contacts: [], cursor: null, has_more: false }) }, abrir: () => json({ error: "forbidden" }, 403) });

      await rejeita(cliente(crm).book(MARCAR), "unavailable");
      expect(crm.chamadas().map(({ tool }) => tool)).not.toContain("crm_book_appointment");
    });

    // Cada caso abaixo é um jeito de o CRM não marcar. Um cliente que resolvesse em qualquer um deles
    // seria lido pela ferramenta como horário marcado.
    it.each<[string, Partial<CrmFalsoOptions>, AgendaErrorKind, AgendaRefusal?]>([
      ["HTTP 4xx", { quebra: (tool) => (tool === "crm_book_appointment" ? new Response("{}", { status: 403 }) : undefined) }, "unavailable"],
      ["HTTP 5xx depois do envio", { quebra: (tool) => (tool === "crm_book_appointment" ? new Response("{}", { status: 502 }) : undefined) }, "uncertain"],
      ["isError do MCP", { quebra: (tool) => (tool === "crm_book_appointment" ? { result: { content: [{ type: "text", text: "boom" }], isError: true } } : undefined) }, "uncertain"],
      ["recusa de negócio", { tools: { crm_book_appointment: () => ({ marcado: false, motivo: "agenda_horario_indisponivel", mensagem: "esse horário acabou de ficar indisponível" }) } }, "refused", "slot_unavailable"],
      ["recusa com motivo desconhecido", { tools: { crm_book_appointment: () => ({ marcado: false, motivo: "motivo_novo", mensagem: "x" }) } }, "refused", "other"],
      ["a mesma chave ainda corre", { tools: { crm_book_appointment: () => ({ marcado: false, motivo: "idempotency_in_progress", mensagem: "x" }) } }, "uncertain"],
      ["resultado incerto declarado pelo CRM", { tools: { crm_book_appointment: () => ({ marcado: false, motivo: "agenda_amigo_unconfirmed", resultado_incerto: true, mensagem: "x" }) } }, "uncertain"],
      ["resposta fora da forma", { tools: { crm_book_appointment: () => ({ ok: true }) } }, "uncertain"],
      ["prazo estourado", { quebra: (tool, signal) => (tool === "crm_book_appointment" ? drippingPings(signal) : undefined) }, "uncertain"],
    ])("%s: rejeita", async (_label, options, kind, refusal) => {
      const crm = crmFalso(options);

      await rejeita(cliente(crm, { timeoutSeconds: 0.2 }).book(MARCAR), kind, refusal);
      // Nenhum caso repete a marcação.
      expect(crm.chamadas().filter(({ tool }) => tool === "crm_book_appointment").length).toBeLessThanOrEqual(1);
    });

    it("prazo estourado antes da escrita: indisponível, e a marcação não sai", async () => {
      const crm = crmFalso({ quebra: (tool, signal) => (tool === "crm_search_contacts" ? drippingPings(signal) : undefined) });

      await rejeita(cliente(crm, { timeoutSeconds: 0.2 }).book(MARCAR), "unavailable");
      expect(crm.chamadas().map(({ tool }) => tool)).not.toContain("crm_book_appointment");
    });
  });

  // O prazo é da operação, e não de cada pedido: quem ligou espera a marcação inteira, de três a seis
  // pedidos em série. Com um prazo por pedido, nenhum destes casos cairia.
  describe("um relógio por operação", () => {
    it("a marcação gasta o prazo nos pedidos antes da escrita: a marcação não sai, e é indisponível", async () => {
      const { clock, after } = relogio();
      const crm = crmFalso({
        tools: {
          crm_list_event_types: after(5000, TIPOS),
          crm_search_contacts: after(5000, { contacts: [contato(CONTATO, QUEM_LIGOU)], cursor: null, has_more: false }),
        },
      });

      await rejeita(cliente(crm, { timeoutSeconds: 10 }, clock).book(MARCAR), "unavailable");
      expect(crm.chamadas().map(({ tool }) => tool)).toEqual(["crm_list_event_types", "crm_search_contacts"]);
    });

    it("a busca de contato em várias páginas conta no mesmo relógio", async () => {
      const { clock, after } = relogio();
      const pagina = (cursor: string | null) => ({ contacts: [contato(OUTRO_CONTATO, "+14155550999")], cursor, has_more: cursor !== null });
      let paginas = 0;
      const crm = crmFalso({
        tools: {
          crm_list_event_types: after(3000, TIPOS),
          crm_search_contacts: () => {
            paginas += 1;
            return after(3000, pagina(paginas < 3 ? `c${paginas}` : null))();
          },
        },
      });

      // Tipos (3 s) e duas páginas (6 s): a terceira página ainda sai, com 1 s; depois dela, nada.
      await rejeita(cliente(crm, { timeoutSeconds: 10 }, clock).book(MARCAR), "unavailable");
      expect(crm.chamadas().map(({ tool }) => tool)).toEqual(["crm_list_event_types", "crm_search_contacts", "crm_search_contacts", "crm_search_contacts"]);
      expect(crm.aberturas).toEqual([]);
    });

    it("a consulta gasta o prazo nos tipos: a consulta dos horários não sai", async () => {
      const { clock, after } = relogio();
      const crm = crmFalso({ tools: { crm_list_event_types: after(10_000, TIPOS) } });

      await rejeita(cliente(crm, { timeoutSeconds: 10 }, clock).freeSlots(JANELA), "unavailable");
      expect(crm.chamadas().map(({ tool }) => tool)).toEqual(["crm_list_event_types"]);
    });

    it("o pedido de escrita herda só o que sobra: corta no resto, e o resultado é incerto", async () => {
      // As respostas "demoram" 9,8 s no relógio falso: sobram 200 ms para a marcação, e quem corta
      // nela é o prazo do próprio pedido.
      const { clock, after } = relogio();
      const crm = crmFalso({
        tools: {
          crm_list_event_types: after(4900, TIPOS),
          crm_search_contacts: after(4900, { contacts: [contato(CONTATO, QUEM_LIGOU)], cursor: null, has_more: false }),
        },
        // Ping devagar: o teto de bytes da resposta não corta antes do prazo.
        quebra: (tool, signal) => (tool === "crm_book_appointment" ? drippingPings(signal, 100) : undefined),
      });

      const started = performance.now();
      await rejeita(cliente(crm, { timeoutSeconds: 10 }, clock).book(MARCAR), "uncertain");
      // Com o prazo inteiro por pedido, a marcação esperaria 10 s.
      expect(performance.now() - started).toBeLessThan(3000);
      expect(crm.chamadas().filter(({ tool }) => tool === "crm_book_appointment")).toHaveLength(1);
    });

    it("dentro do prazo, a marcação sai normalmente", async () => {
      const { clock, after } = relogio();
      const crm = crmFalso({
        tools: {
          crm_list_event_types: after(3000, TIPOS),
          crm_search_contacts: after(3000, { contacts: [contato(CONTATO, QUEM_LIGOU)], cursor: null, has_more: false }),
        },
      });

      expect(await cliente(crm, { timeoutSeconds: 10 }, clock).book(MARCAR)).toMatchObject({ id: COMPROMISSO });
    });
  });

  describe("remarcar", () => {
    it("move o compromisso com a chave de idempotência no cabeçalho, e nunca como argumento", async () => {
      const crm = crmFalso();

      const remarcado = await cliente(crm).reschedule({ appointmentId: COMPROMISSO, startsAt: "2026-11-20T14:00:00-03:00", callId: "call-1", agentId: AGENTE });

      expect(remarcado).toEqual({ id: COMPROMISSO, startsAt: "2026-11-20T17:00:00+00:00", awaitingConfirmation: true, trace: { idempotencyKey: CHAVE, appointmentId: COMPROMISSO } });
      const [chamada] = crm.chamadas();
      // Só o cabeçalho: um CRM anterior à 1.128.0 o ignora, e um argumento novo é contrato que ele não tem.
      expect(chamada?.args).toEqual({ appointment_id: COMPROMISSO, new_starts_at: "2026-11-20T14:00:00-03:00" });
      expect(chamada?.headers["idempotency-key"]).toBe(CHAVE);
    });

    describe("a remarcação só é dita como certa com o horário conferido para o atendimento do compromisso", () => {
      const QUINTA = { appointmentId: COMPROMISSO, startsAt: "2026-11-19T14:00:00-03:00", callId: "call-1", agentId: AGENTE };
      const comTipo = (slug: string) => ({ ...COMPROMISSOS, compromissos: COMPROMISSOS.compromissos.map((item) => ({ ...item, tipo: { id: CONTATO, slug, nome: slug } })) });

      it.each<[string, Partial<CrmFalsoOptions>, boolean]>([
        ["o mesmo atendimento", { tools: { crm_list_appointments: () => comTipo("consulta") } }, false],
        ["outro atendimento", { tools: { crm_list_appointments: () => comTipo("visita-de-orcamento") } }, true],
        ["CRM que não diz o atendimento", {}, true],
        ["compromisso à espera da equipe", { tools: { crm_list_appointments: () => comTipo("consulta"), crm_reschedule_appointment: () => ({ remarcado: true, compromisso: { ...MARCADO.compromisso, status: "pending" } }) } }, true],
        // A repetição num CRM anterior à 1.128.0: o compromisso já está no horário, e a resposta não diz a situação dele.
        ["CRM que não diz a situação do compromisso", { tools: { crm_list_appointments: () => comTipo("consulta"), crm_reschedule_appointment: () => ({ remarcado: true, compromisso: { id: COMPROMISSO, inalterado: true } }) } }, true],
        ["agenda externa nunca lida", { tools: { crm_list_appointments: () => comTipo("consulta"), crm_find_free_slots: () => ({ ...HORARIOS, agenda_externa_nunca_lida: true }) } }, true],
      ])("%s", async (_label, options, awaiting) => {
        const agenda = cliente(crmFalso(options));
        await agenda.upcoming({ callerE164: QUEM_LIGOU, callId: "call-1" });
        await agenda.freeSlots(JANELA);

        expect((await agenda.reschedule(QUINTA)).awaitingConfirmation).toBe(awaiting);
      });
    });

    it("remarcar para o mesmo horário: o CRM devolve só o id, e o horário é o pedido", async () => {
      const crm = crmFalso({ tools: { crm_reschedule_appointment: () => ({ remarcado: true, compromisso: { id: COMPROMISSO, inalterado: true } }) } });

      expect(await cliente(crm).reschedule({ appointmentId: COMPROMISSO, startsAt: "2026-11-20T14:00:00-03:00", callId: "call-1", agentId: AGENTE })).toMatchObject({
        id: COMPROMISSO,
        startsAt: "2026-11-20T14:00:00-03:00",
      });
    });

    it.each<[string, Partial<CrmFalsoOptions>, AgendaErrorKind, AgendaRefusal?]>([
      ["compromisso que não existe", { tools: { crm_reschedule_appointment: () => ({ remarcado: false, motivo: "not_found", mensagem: "x" }) } }, "refused", "appointment_not_found"],
      ["prazo estourado", { quebra: (tool, signal) => (tool === "crm_reschedule_appointment" ? drippingPings(signal) : undefined) }, "uncertain"],
      ["resposta fora da forma", { tools: { crm_reschedule_appointment: () => ({ remarcado: true }) } }, "uncertain"],
    ])("%s: rejeita", async (_label, options, kind, refusal) => {
      await rejeita(cliente(crmFalso(options), { timeoutSeconds: 0.2 }).reschedule({ appointmentId: COMPROMISSO, startsAt: "2026-11-20T14:00:00-03:00", callId: "call-1", agentId: AGENTE }), kind, refusal);
    });
  });

  describe("a gravação da escrita fora do processo", () => {
    const OCUPADO = { marcado: false, motivo: "horario_indisponivel", horarios: [], fuso_da_regra: "America/Sao_Paulo", fuso_suposto: false, agenda_externa_nunca_lida: false };
    const pedido = { serviceType: "Consulta", day: "2026-11-19", time: "14:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE };

    it.each<[string, CrmFalsoOptions, string[]]>([
      ["marcou", {}, ["applied"]],
      ["o horário estava ocupado", { tools: { crm_find_and_book_appointment: () => OCUPADO } }, ["not_applied"]],
      ["o CRM recusou", { tools: { crm_find_and_book_appointment: () => ({ marcado: false, motivo: "agenda_sem_responsavel" }) } }, ["not_applied"]],
      ["a resposta se perdeu", { quebra: (tool) => (tool === "crm_find_and_book_appointment" ? json({}, 502) : undefined) }, []],
    ])("grava antes de enviar, e depois só o que se soube: %s", async (_label, options, desfechos) => {
      const crm = crmFalso(options);
      const escrita = () => crm.chamadas().some(({ tool }) => tool === "crm_find_and_book_appointment");
      const visto: unknown[] = [];
      const agenda = createDeskcommAgendaClient(
        { baseUrl: CRM, token: "dsk_teste", installationId: INSTALACAO },
        {
          clock: { now: () => AGORA },
          net: { fetch: crm.fetch, lookup: fakeLookup() },
          newIdempotencyKey: () => CHAVE,
          journal: {
            open: async ({ idempotencyKey, tool, crmOrigin }) => void visto.push({ idempotencyKey, tool, crmOrigin, jaEnviou: escrita() }),
            settled: async (_key, outcome) => void visto.push(outcome),
          },
        },
      );
      await agenda.bookAt(pedido).catch(() => undefined);
      expect(escrita()).toBe(true);
      expect(visto).toEqual([{ idempotencyKey: CHAVE, tool: "crm_find_and_book_appointment", crmOrigin: CRM, jaEnviou: false }, ...desfechos]);
    });
  });

  describe("resultado incerto: a mesma operação guarda a identidade", () => {
    const SEXTA = "2026-11-20T14:00:00-03:00";
    const SEXTA_EM_UTC = "2026-11-20T17:00:00Z";
    const SEGUNDA = "2026-11-23T14:00:00-03:00";
    const VAZIA = { compromissos: [], proximo: null };

    /** Um cliente com uma chave nova por operação, para ver quando ela se repete. */
    function comChaves(crm: ReturnType<typeof crmFalso>, timeoutSeconds?: number) {
      let next = 0;
      return createDeskcommAgendaClient(
        { baseUrl: CRM, token: "dsk_teste", installationId: INSTALACAO, ...(timeoutSeconds !== undefined && { timeoutSeconds }) },
        { clock: { now: () => AGORA }, journal: semGravar, net: { fetch: crm.fetch, lookup: fakeLookup() }, newIdempotencyKey: () => `chave-${(next += 1)}` },
      );
    }
    const escritas = (crm: ReturnType<typeof crmFalso>, tool: string) =>
      crm.chamadas().filter((chamada) => chamada.tool === tool).map((chamada) => ({ key: chamada.headers["idempotency-key"], args: chamada.args }));
    const remarcar = (startsAt: string, callId = "call-1") => ({ appointmentId: COMPROMISSO, startsAt, callId, agentId: AGENTE });
    const remarcado = (args: Record<string, unknown>) => ({ remarcado: true, compromisso: { ...MARCADO.compromisso, starts_at: args.new_starts_at } });
    /** Falha com HTTP 502 nas primeiras `times` chamadas da ferramenta, e depois responde. */
    const cai = (target: string, times: number) => {
      let failed = 0;
      return (tool: string): Reply | undefined => (tool === target && (failed += 1) <= times ? json({}, 502) : undefined);
    };

    it("repetir o pedido leva a mesma chave e o mesmo corpo, ainda que o instante venha escrito de outro jeito", async () => {
      const crm = crmFalso({ tools: { crm_reschedule_appointment: remarcado, crm_list_appointments: () => VAZIA }, quebra: cai("crm_reschedule_appointment", 1) });
      const agenda = comChaves(crm);

      await rejeita(agenda.reschedule(remarcar(SEXTA)), "uncertain");
      await agenda.reschedule(remarcar(SEXTA_EM_UTC));

      const args = { appointment_id: COMPROMISSO, new_starts_at: SEXTA };
      expect(escritas(crm, "crm_reschedule_appointment")).toEqual([{ key: "chave-1", args }, { key: "chave-1", args }]);
    });

    it("mudar de ideia é outra operação: sexta, segunda e sexta de novo levam três chaves", async () => {
      const crm = crmFalso({ tools: { crm_reschedule_appointment: remarcado } });
      const agenda = comChaves(crm);

      for (const quando of [SEXTA, SEGUNDA, SEXTA]) await agenda.reschedule(remarcar(quando));

      expect(escritas(crm, "crm_reschedule_appointment").map((escrita) => escrita.key)).toEqual(["chave-1", "chave-2", "chave-3"]);
    });

    it("incerto, outro horário gravado e o primeiro de novo: a chave antiga não volta", async () => {
      const crm = crmFalso({ tools: { crm_reschedule_appointment: remarcado, crm_list_appointments: () => VAZIA }, quebra: cai("crm_reschedule_appointment", 1) });
      const agenda = comChaves(crm);

      await rejeita(agenda.reschedule(remarcar(SEXTA)), "uncertain");
      await agenda.reschedule(remarcar(SEGUNDA));
      await agenda.reschedule(remarcar(SEXTA));

      expect(escritas(crm, "crm_reschedule_appointment").map((escrita) => escrita.key)).toEqual(["chave-1", "chave-2", "chave-3"]);
    });

    it("outra ligação não herda a operação incerta", async () => {
      const crm = crmFalso({ tools: { crm_reschedule_appointment: remarcado, crm_list_appointments: () => VAZIA }, quebra: cai("crm_reschedule_appointment", 1) });
      const agenda = comChaves(crm);

      await rejeita(agenda.reschedule(remarcar(SEXTA)), "uncertain");
      await agenda.reschedule(remarcar(SEXTA, "call-2"));

      expect(escritas(crm, "crm_reschedule_appointment").map((escrita) => escrita.key)).toEqual(["chave-1", "chave-2"]);
    });

    it("a resposta se perdeu e a agenda já mostra o horário novo: remarcado, sem segunda escrita", async () => {
      const [compromisso] = COMPROMISSOS.compromissos;
      const crm = crmFalso({
        tools: { crm_list_appointments: () => ({ compromissos: [{ ...compromisso, id: COMPROMISSO, inicio: SEXTA_EM_UTC, situacao: "confirmed" }], proximo: null }) },
        quebra: cai("crm_reschedule_appointment", 99),
      });

      expect(await comChaves(crm).reschedule(remarcar(SEXTA))).toEqual({ id: COMPROMISSO, startsAt: SEXTA_EM_UTC, awaitingConfirmation: true, trace: { idempotencyKey: "chave-1", appointmentId: COMPROMISSO, settledBy: "agenda" } });

      expect(crm.chamadas().map((chamada) => chamada.tool)).toEqual(["crm_reschedule_appointment", "desklabs_get_receipt", "crm_list_appointments"]);
      expect(crm.chamadas()[2]?.args).toEqual({ de: "2026-11-20T17:00:00.000Z", ate: "2026-11-20T17:01:00.000Z", limite: 50 });
    });

    it.each<[string, () => unknown]>([
      ["o compromisso não está no horário novo", () => VAZIA],
      ["está lá outro compromisso", () => ({ compromissos: [{ ...COMPROMISSOS.compromissos[0], id: OUTRO_CONTATO, inicio: SEXTA_EM_UTC }], proximo: null })],
      ["a conferência também falha", () => ({ motivo: "erro_interno" })],
    ])("a conferência não prova a remarcação (%s): continua incerto, e nunca vira negativa", async (_label, listar) => {
      const crm = crmFalso({ tools: { crm_list_appointments: listar }, quebra: cai("crm_reschedule_appointment", 99) });

      await rejeita(comChaves(crm).reschedule(remarcar(SEXTA)), "uncertain");
    });

    it("recusa é resposta: não há o que conferir", async () => {
      const crm = crmFalso({ tools: { crm_reschedule_appointment: () => ({ remarcado: false, motivo: "horario_indisponivel" }) } });

      await rejeita(comChaves(crm).reschedule(remarcar(SEXTA)), "refused", "slot_unavailable");
      expect(crm.chamadas().map((chamada) => chamada.tool)).toEqual(["crm_reschedule_appointment"]);
    });

    it("marcar de novo depois de um resultado incerto leva a mesma chave; depois de marcado, uma nova", async () => {
      const crm = crmFalso({ quebra: cai("crm_book_appointment", 1) });
      const agenda = comChaves(crm);

      await rejeita(agenda.book(MARCAR), "uncertain");
      await agenda.book(MARCAR);
      await agenda.book(MARCAR);

      expect(escritas(crm, "crm_book_appointment").map((escrita) => escrita.key)).toEqual(["chave-1", "chave-1", "chave-2"]);
    });

    it("marcar o dia e a hora ditos, de novo, depois de um resultado incerto: a mesma chave", async () => {
      const crm = crmFalso({ quebra: cai("crm_find_and_book_appointment", 1) });
      const agenda = comChaves(crm);
      const pedido = { serviceType: "Consulta", day: "2026-11-19", time: "14:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE };

      await rejeita(agenda.bookAt(pedido), "uncertain");
      await agenda.bookAt(pedido);

      expect(escritas(crm, "crm_find_and_book_appointment").map((escrita) => escrita.key)).toEqual(["chave-1", "chave-1"]);
    });

    it("\"ocupado\" na repetição pode ser a própria marcação: continua incerto, e não oferece outro horário", async () => {
      const ocupado = { marcado: false, motivo: "horario_indisponivel", horarios: [], fuso_da_regra: "America/Sao_Paulo", fuso_suposto: false, agenda_externa_nunca_lida: false };
      const crm = crmFalso({ tools: { crm_find_and_book_appointment: () => ocupado }, quebra: cai("crm_find_and_book_appointment", 1) });
      const agenda = comChaves(crm);
      const pedido = { serviceType: "Consulta", day: "2026-11-19", time: "14:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE };

      await rejeita(agenda.bookAt(pedido), "uncertain");
      await rejeita(agenda.bookAt(pedido), "uncertain");
      expect(await agenda.bookAt({ ...pedido, time: "15:00" })).toMatchObject({ booked: false });
    });

    it("\"9:00\" e \"09:00\" são o mesmo pedido: a repetição sai com a mesma chave e o mesmo corpo", async () => {
      const crm = crmFalso({ quebra: cai("crm_find_and_book_appointment", 1) });
      const agenda = comChaves(crm);
      const pedido = { serviceType: "Consulta", day: "2026-11-19", time: "9:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE };

      await rejeita(agenda.bookAt(pedido), "uncertain");
      await agenda.bookAt({ ...pedido, time: "09:00" });

      const [primeira, segunda] = escritas(crm, "crm_find_and_book_appointment");
      expect(segunda).toEqual(primeira);
    });

    // A escrita caiu sem resposta, e o CRM parou de vez: a repetição nem chega à escrita.
    it.each(["crm_list_event_types", "crm_search_contacts"])("a repetição que falha em %s, antes da escrita, não desfaz a dúvida da primeira", async (leitura) => {
      const pedido = { serviceType: "Consulta", day: "2026-11-19", time: "14:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE };
      let caiu = false;
      const crm = crmFalso({
        quebra: (tool) => {
          if (tool === "crm_book_appointment" || tool === "crm_find_and_book_appointment") return json({}, 502);
          return caiu && tool === leitura ? json({}, 401) : undefined;
        },
      });
      const agenda = comChaves(crm);
      await rejeita(agenda.book(MARCAR), "uncertain");
      await rejeita(agenda.bookAt(pedido), "uncertain");
      caiu = true;

      expect((await rejeita(agenda.book({ ...MARCAR, startsAt: "2026-11-19T17:00:00Z" }), "uncertain")).trace).toEqual({ idempotencyKey: "chave-1" });
      expect(await rejeita(agenda.bookAt(pedido), "uncertain")).toMatchObject({ trace: { idempotencyKey: "chave-2" }, failure: "unauthorized" });
      // Outro horário e outra ligação não têm escrita em dúvida: nada foi marcado.
      await rejeita(agenda.bookAt({ ...pedido, time: "15:00" }), "unavailable");
      await rejeita(agenda.book({ ...MARCAR, callId: "call-2" }), "unavailable");
    });
  });

  // Os dois lados do protocolo da DeskLabs (decisão 0025): o contexto que vai, o recibo que volta e a
  // consulta dele quando a resposta se perde.
  describe("protocolo", () => {
    const CHAVE_2 = "6a1d2d2f-9b63-4d8f-8b54-3a7e1a3c0f21";
    const RECIBO_ID = "4f506172-8c9d-4eaf-9a21-3c4d5e6f7077";
    const NOVO_HORARIO = "2026-11-20T14:00:00-03:00";
    const REMARCAR = { appointmentId: COMPROMISSO, startsAt: NOVO_HORARIO, callId: "call-1", agentId: AGENTE };
    const DITO = { serviceType: "Consulta", day: "2026-11-19", time: "14:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE };
    const recibo = (extra: Record<string, unknown> = {}) => ({
      protocol_version: "0.1.0",
      receipt_id: RECIBO_ID,
      idempotency_key: CHAVE,
      correlation_id: "call-1",
      state: "completed",
      outcome: "applied",
      deduplicated: false,
      occurred_at: "2026-11-17T15:00:01Z",
      resource: { type: "appointment", id: COMPROMISSO },
      ...extra,
    });
    const GUARDADO = { id: RECIBO_ID, state: "completed", outcome: "applied", deduplicated: false, occurredAt: "2026-11-17T15:00:01Z" };
    const achado = (extra: Record<string, unknown> = {}) => () => ({ found: true, receipt: recibo(extra), absence_is_proof: true });
    /** O CRM responde à escrita com HTTP 502, e a consulta do recibo responde `consulta`. */
    const perdeu = (tool: string, consulta: () => unknown, extra: CrmFalsoOptions = {}) =>
      crmFalso({ ...extra, tools: { desklabs_get_receipt: consulta, crm_list_appointments: () => ({ compromissos: [], proximo: null }), ...extra.tools }, quebra: (name) => (name === tool ? new Response("{}", { status: 502, headers: { "x-request-id": "req-1" } }) : undefined) });
    const nomes = (crm: ReturnType<typeof crmFalso>) => crm.chamadas().map((chamada) => chamada.tool);

    it("a escrita leva o contexto em _meta, com a mesma chave do cabeçalho; a leitura, não", async () => {
      const crm = crmFalso();
      await cliente(crm).book(MARCAR);

      const [tipos, , marcacao] = crm.chamadas();
      expect(tipos?.meta).toBeUndefined();
      expect(marcacao?.headers["idempotency-key"]).toBe(CHAVE);
      expect(marcacao?.meta).toEqual({
        "desklabs.protocol/context": {
          protocol_version: "0.1.0",
          idempotency_key: CHAVE,
          correlation_id: "call-1",
          hop: 0,
          actor: { product: "deskvoice", installation_id: INSTALACAO, agent: AGENTE },
        },
      });
    });

    it("o recibo e o X-Request-Id da resposta vão no rastro, sem o que o CRM escreveu a mais", async () => {
      const crm = crmFalso({
        requestId: "req-9",
        meta: (tool) => (tool === "crm_book_appointment" ? { _meta: { "desklabs.protocol/receipt": recibo({ contato: "Fulana", error: null }) } } : undefined),
      });
      expect((await cliente(crm).book(MARCAR)).trace).toEqual({ idempotencyKey: CHAVE, requestId: "req-9", appointmentId: COMPROMISSO, receipt: GUARDADO });
    });

    it.each<[string, unknown]>([
      ["de outra chave", recibo({ idempotency_key: CHAVE_2 })],
      ["fora da forma", recibo({ outcome: "talvez" })],
      ["de uma versão que não se fala", recibo({ protocol_version: "0.2.0" })],
      ["que não é objeto", "recibo"],
    ])("recibo %s é ignorado, e a marcação vale pelo corpo", async (_label, valor) => {
      const crm = crmFalso({ meta: () => ({ _meta: { "desklabs.protocol/receipt": valor } }) });
      expect(await cliente(crm).book(MARCAR)).toMatchObject({ id: COMPROMISSO, trace: { idempotencyKey: CHAVE } });
      expect((await cliente(crm).book(MARCAR)).trace).not.toHaveProperty("receipt");
    });

    it("a resposta se perdeu e o recibo diz applied: sucesso nas três escritas, sem segunda escrita nem leitura da agenda", async () => {
      const marcou = perdeu("crm_book_appointment", achado());
      expect(await cliente(marcou).book(MARCAR)).toEqual({
        id: COMPROMISSO,
        startsAt: MARCAR.startsAt,
        awaitingConfirmation: true,
        trace: { idempotencyKey: CHAVE, requestId: "req-1", appointmentId: COMPROMISSO, receipt: GUARDADO, settledBy: "receipt" },
      });
      expect(nomes(marcou)).toEqual(["crm_list_event_types", "crm_search_contacts", "crm_book_appointment", "desklabs_get_receipt"]);
      expect(marcou.chamadas().at(-1)?.args).toEqual({ idempotency_key: CHAVE });

      const remarcou = perdeu("crm_reschedule_appointment", achado());
      expect(await cliente(remarcou).reschedule(REMARCAR)).toMatchObject({ id: COMPROMISSO, startsAt: NOVO_HORARIO });
      expect(nomes(remarcou)).toEqual(["crm_reschedule_appointment", "desklabs_get_receipt"]);

      // O recibo não diz se a agenda externa já foi lida: a equipe confirma, ainda que a ligação tenha consultado horários.
      const dito = cliente(perdeu("crm_find_and_book_appointment", achado()));
      await dito.freeSlots(JANELA);
      expect(await dito.bookAt(DITO)).toMatchObject({ booked: true, appointment: { id: COMPROMISSO, startsAt: "2026-11-19T14:00:00", awaitingConfirmation: true } });
    });

    it("marcação provada só pelo recibo de um horário conferido na ligação: pode dizer que está marcado", async () => {
      const agenda = cliente(perdeu("crm_book_appointment", achado()));
      await agenda.freeSlots(JANELA);
      expect((await agenda.book(MARCAR)).awaitingConfirmation).toBe(false);
    });

    it("compromisso à espera da equipe, remarcado e provado só pelo recibo: o recibo não diz a situação dele, e a equipe confirma", async () => {
      const lista = { ...COMPROMISSOS, compromissos: [{ ...COMPROMISSOS.compromissos[0], situacao: "pending", tipo: { id: CONTATO, slug: "consulta", nome: "Consulta" } }] };
      const agenda = cliente(perdeu("crm_reschedule_appointment", achado(), { tools: { crm_list_appointments: () => lista } }));
      await agenda.upcoming({ callerE164: QUEM_LIGOU, callId: "call-1" });
      await agenda.freeSlots(JANELA);
      expect(await agenda.reschedule({ ...REMARCAR, startsAt: MARCAR.startsAt })).toMatchObject({ awaitingConfirmation: true, trace: { settledBy: "receipt" } });
    });

    it.each<[unknown, boolean]>([
      [{ required: true, state: "pending" }, true],
      [{ required: true }, true],
      [{ required: true, state: "approved" }, false],
      [{ required: false }, false],
    ])("aprovação no recibo %j: a equipe ainda confirma? %s", async (approval, awaiting) => {
      const agenda = cliente(perdeu("crm_book_appointment", achado({ approval })));
      await agenda.freeSlots(JANELA);
      expect((await agenda.book(MARCAR)).awaitingConfirmation).toBe(awaiting);
    });

    it("atendimento que a equipe confirma: o recibo não faz a marcação parecer confirmada", async () => {
      const crm = perdeu("crm_book_appointment", achado(), { tools: { crm_list_event_types: () => ({ tipos: [{ ...TIPOS.tipos[0], precisa_confirmacao: true }] }) } });
      const agenda = cliente(crm);
      await agenda.freeSlots(JANELA);
      expect((await agenda.book(MARCAR)).awaitingConfirmation).toBe(true);
    });

    it("not_applied no recibo: recusa, e o pedido seguinte é operação nova", async () => {
      const chaves = [CHAVE, CHAVE_2];
      const crm = perdeu("crm_reschedule_appointment", achado({ state: "failed", outcome: "not_applied" }));
      const agenda = createDeskcommAgendaClient(
        { baseUrl: CRM, token: "dsk_teste", installationId: INSTALACAO },
        { clock: { now: () => AGORA }, journal: semGravar, net: { fetch: crm.fetch, lookup: fakeLookup() }, newIdempotencyKey: () => chaves.shift() ?? "acabou" },
      );
      const error = await rejeita(agenda.reschedule(REMARCAR), "refused", "other");
      expect(error.trace).toMatchObject({ idempotencyKey: CHAVE, receipt: { outcome: "not_applied", state: "failed" }, settledBy: "receipt" });
      expect(nomes(crm)).toEqual(["crm_reschedule_appointment", "desklabs_get_receipt"]);

      await agenda.reschedule(REMARCAR).catch(() => undefined);
      expect(crm.chamadas().filter(({ tool }) => tool === "crm_reschedule_appointment").map(({ headers }) => headers["idempotency-key"])).toEqual([CHAVE, CHAVE_2]);
    });

    it("sem recibo e a ausência prova: recusa quando o CRM terminou de responder à escrita, com a mesma chave na repetição", async () => {
      const crm = crmFalso({
        requestId: "req-1",
        tools: { desklabs_get_receipt: () => ({ found: false, absence_is_proof: true }) },
        quebra: (tool) => (tool === "crm_reschedule_appointment" ? { result: { content: [{ type: "text", text: "papel insuficiente" }], isError: true } } : undefined),
      });
      let chaves = 0;
      const agenda = createDeskcommAgendaClient(
        { baseUrl: CRM, token: "dsk_teste", installationId: INSTALACAO },
        { clock: { now: () => AGORA }, journal: semGravar, net: { fetch: crm.fetch, lookup: fakeLookup() }, newIdempotencyKey: () => `chave-${(chaves += 1)}` },
      );
      expect((await rejeita(agenda.reschedule(REMARCAR), "refused", "other")).trace).toEqual({ idempotencyKey: "chave-1", requestId: "req-1", settledBy: "absence" });
      await rejeita(agenda.reschedule(REMARCAR), "refused");
      expect(crm.chamadas().filter(({ tool }) => tool === "crm_reschedule_appointment").map(({ headers }) => headers["idempotency-key"])).toEqual(["chave-1", "chave-1"]);
    });

    it("sem recibo e a escrita ainda pode estar no caminho (o prazo estourou): a ausência não vira negativa", async () => {
      const crm = crmFalso({
        requestId: "req-1",
        tools: { desklabs_get_receipt: () => ({ found: false, absence_is_proof: true }), crm_list_appointments: () => ({ compromissos: [], proximo: null }) },
        quebra: (tool, signal) => (tool === "crm_reschedule_appointment" ? drippingPings(signal) : undefined),
      });
      // O relógio do cliente está parado: sobra prazo para a consulta depois de a escrita estourar o dela.
      await rejeita(cliente(crm, { timeoutSeconds: 0.2 }).reschedule(REMARCAR), "uncertain");
      expect(nomes(crm)).toEqual(["crm_reschedule_appointment", "desklabs_get_receipt", "crm_list_appointments"]);
    });

    it.each<[string, () => unknown]>([
      ["recibo com outcome unknown", achado({ state: "working", outcome: "unknown" })],
      ["trabalho que falhou sem saber do efeito", achado({ state: "failed", outcome: "unknown" })],
      ["not_applied de um trabalho que não terminou", achado({ state: "working", outcome: "not_applied" })],
      ["recibo de outra chave", achado({ idempotency_key: CHAVE_2 })],
      ["recibo de outro compromisso", achado({ resource: { type: "appointment", id: OUTRO_CONTATO } })],
      ["sem recibo, e a ausência não prova", () => ({ found: false, absence_is_proof: false })],
      ["sem recibo, sem dizer se prova", () => ({ found: false })],
      ["resposta fora da forma", () => ({ ok: true })],
    ])("%s: segue para a leitura da agenda e continua incerto, nunca negativa", async (_label, consulta) => {
      const crm = perdeu("crm_reschedule_appointment", consulta);
      await rejeita(cliente(crm).reschedule(REMARCAR), "uncertain");
      expect(nomes(crm)).toEqual(["crm_reschedule_appointment", "desklabs_get_receipt", "crm_list_appointments"]);
    });

    it.each<[string, () => Reply]>([
      ["a ferramenta não existe (erro JSON-RPC)", () => ({ error: { code: -32602, message: "Tool desklabs_get_receipt not found" } })],
      ["a ferramenta não existe (isError)", () => ({ result: { content: [{ type: "text", text: "Tool desklabs_get_receipt not found" }], isError: true } })],
      ["a consulta cai", () => json({}, 500)],
    ])("CRM antigo, %s: o caminho de sempre, com a leitura da agenda", async (_label, consulta) => {
      const [compromisso] = COMPROMISSOS.compromissos;
      const quebra = (tool: string): Reply | undefined => (tool === "crm_reschedule_appointment" || tool === "crm_book_appointment" ? json({}, 502) : tool === "desklabs_get_receipt" ? consulta() : undefined);
      const achou = crmFalso({ quebra, tools: { crm_list_appointments: () => ({ compromissos: [{ ...compromisso, id: COMPROMISSO, inicio: "2026-11-20T17:00:00Z", situacao: "confirmed" }], proximo: null }) } });

      expect(await cliente(achou).reschedule(REMARCAR)).toMatchObject({ id: COMPROMISSO, trace: { settledBy: "agenda" } });
      await rejeita(cliente(achou).book(MARCAR), "uncertain");
      await rejeita(cliente(crmFalso({ quebra, tools: { crm_list_appointments: () => ({ compromissos: [], proximo: null }) } })).reschedule(REMARCAR), "uncertain");
    });

    it("a recusa cujo próprio recibo diz que não se sabe não é negativa", async () => {
      const crm = crmFalso({
        tools: { crm_reschedule_appointment: () => ({ remarcado: false, motivo: "horario_indisponivel" }), crm_list_appointments: () => ({ compromissos: [], proximo: null }) },
        meta: (tool) => (tool === "crm_reschedule_appointment" ? { _meta: { "desklabs.protocol/receipt": recibo({ state: "working", outcome: "unknown" }) } } : undefined),
      });
      await rejeita(cliente(crm).reschedule(REMARCAR), "uncertain");
    });

    it("\"ocupado\" na repetição, com recibo de que a chave nada gravou: o horário é de outra pessoa, e os livres são oferecidos", async () => {
      const ocupado = { marcado: false, motivo: "horario_indisponivel", horarios: [], fuso_da_regra: "America/Sao_Paulo", fuso_suposto: false, agenda_externa_nunca_lida: false };
      let quedas = 1;
      const crm = crmFalso({
        tools: { crm_find_and_book_appointment: () => ocupado },
        // A primeira tentativa terminou: o CRM respondeu a ela, com o id do pedido.
        quebra: (tool) => (tool === "crm_find_and_book_appointment" && quedas-- > 0 ? new Response("{}", { status: 502, headers: { "x-request-id": "req-1" } }) : undefined),
        meta: () => ({ _meta: { "desklabs.protocol/receipt": recibo({ state: "rejected", outcome: "not_applied", resource: undefined }) } }),
      });
      const agenda = cliente(crm);
      await rejeita(agenda.bookAt(DITO), "uncertain");
      expect(await agenda.bookAt(DITO)).toMatchObject({ booked: false, trace: { receipt: { outcome: "not_applied" } } });
    });

    /** `tool` some na primeira vez, sem resposta nenhuma; da segunda em diante devolve `corpo` com o recibo `extra`. */
    const repeteERecusa = (tool: string, corpo: unknown, extra: Record<string, unknown>, consulta: () => unknown, primeira: () => Reply = () => json({}, 502)) => {
      let quedas = 1;
      return crmFalso({
        requestId: "req-2",
        tools: { [tool]: () => corpo, desklabs_get_receipt: consulta, crm_list_appointments: () => ({ compromissos: [], proximo: null }) },
        quebra: (name) => (name === tool && quedas-- > 0 ? primeira() : undefined),
        meta: (name) => (name === tool ? { _meta: { "desklabs.protocol/receipt": recibo({ state: "rejected", outcome: "not_applied", resource: undefined, ...extra }) } } : undefined),
      });
    };
    const LIVRES = { marcado: false, motivo: "horario_indisponivel", horarios: [], fuso_da_regra: "America/Sao_Paulo", fuso_suposto: false, agenda_externa_nunca_lida: false };
    const SEM_RECIBO = () => ({ found: false, absence_is_proof: true });

    it("a repetição recusada com not_applied, e a primeira tentativa sem resposta: ela ainda pode gravar, e nada vira negativa", async () => {
      const dito = cliente(repeteERecusa("crm_find_and_book_appointment", LIVRES, {}, SEM_RECIBO));
      await rejeita(dito.bookAt(DITO), "uncertain");
      await rejeita(dito.bookAt(DITO), "uncertain");

      const marcou = cliente(repeteERecusa("crm_book_appointment", { marcado: false, motivo: "agenda_horario_indisponivel" }, {}, SEM_RECIBO));
      await rejeita(marcou.book(MARCAR), "uncertain");
      await rejeita(marcou.book(MARCAR), "uncertain");

      const remarcou = cliente(repeteERecusa("crm_reschedule_appointment", { remarcado: false, motivo: "horario_indisponivel" }, {}, SEM_RECIBO));
      await rejeita(remarcou.reschedule(REMARCAR), "uncertain");
      await rejeita(remarcou.reschedule(REMARCAR), "uncertain");
    });

    it("a mesma repetição, quando o recibo guardado diz que a primeira gravou: marcado, sem oferecer outro horário", async () => {
      let consultas = 0;
      const crm = repeteERecusa("crm_find_and_book_appointment", LIVRES, {}, () => ((consultas += 1) === 1 ? SEM_RECIBO() : achado()()));
      const agenda = cliente(crm);
      await rejeita(agenda.bookAt(DITO), "uncertain");
      expect(await agenda.bookAt(DITO)).toMatchObject({ booked: true, appointment: { id: COMPROMISSO }, trace: { settledBy: "receipt" } });
    });

    it("idempotency_conflict na repetição diz que a chave já foi usada, e não que nada gravou: o recibo dele não prova", async () => {
      const conflito = { marcado: false, motivo: "idempotency_conflict", mensagem: "x" };
      const respondida = () => new Response("{}", { status: 502, headers: { "x-request-id": "req-1" } });
      const error = { code: "idempotency_conflict", retry: "never" };
      for (const primeira of [() => json({}, 502), respondida]) {
        const incerta = cliente(repeteERecusa("crm_find_and_book_appointment", conflito, { error }, () => ({ found: false }), primeira));
        await rejeita(incerta.bookAt(DITO), "uncertain");
        const falha = await rejeita(incerta.bookAt(DITO), "uncertain");
        expect(falha.trace).not.toHaveProperty("receipt");

        let consultas = 0;
        const gravou = cliente(repeteERecusa("crm_find_and_book_appointment", conflito, { error }, () => ((consultas += 1) === 1 ? { found: false } : achado()()), primeira));
        await rejeita(gravou.bookAt(DITO), "uncertain");
        expect(await gravou.bookAt(DITO)).toMatchObject({ booked: true, appointment: { id: COMPROMISSO } });
      }
    });

    it("recusa com recibo not_applied na primeira tentativa continua recusa, ainda que a resposta não traga o X-Request-Id", async () => {
      const crm = crmFalso({
        quebra: (tool) =>
          tool === "crm_book_appointment"
            ? { result: { content: [{ type: "text", text: "x" }], isError: true, _meta: { "desklabs.protocol/receipt": recibo({ state: "rejected", outcome: "not_applied", resource: undefined, error: { code: "rate_limited" } }) } } }
            : undefined,
      });
      expect((await rejeita(cliente(crm).book(MARCAR), "refused", "other")).trace).toMatchObject({ settledBy: "receipt" });
      expect(nomes(crm)).not.toContain("desklabs_get_receipt");
    });

    /** A resposta do CRM que recusa sem recibo: só o erro do protocolo em `_meta`. */
    const erroSemRecibo = (code: string, outcome = "not_applied", extra: Record<string, unknown> = {}) => ({
      result: { content: [{ type: "text", text: "x" }], isError: true, _meta: { "desklabs.protocol/error": { code, outcome, retry: "never" }, ...extra } },
    });
    const NAO_PROVA = () => ({ found: false, absence_is_proof: false });
    const ESCRITAS: [string, (agenda: ReturnType<typeof cliente>) => Promise<unknown>][] = [
      ["crm_book_appointment", (agenda) => agenda.book(MARCAR)],
      ["crm_find_and_book_appointment", (agenda) => agenda.bookAt(DITO)],
      ["crm_reschedule_appointment", (agenda) => agenda.reschedule(REMARCAR)],
    ];
    /** `tool` responde `respostas` na ordem, e a última se repete; a consulta do recibo nada prova. */
    const responde = (tool: string, ...respostas: (() => Reply)[]) => {
      let vez = 0;
      return crmFalso({
        tools: { desklabs_get_receipt: NAO_PROVA, crm_list_appointments: () => ({ compromissos: [], proximo: null }) },
        quebra: (name) => (name === tool ? respostas[Math.min(vez++, respostas.length - 1)]?.() : undefined),
      });
    };

    describe.each(ESCRITAS)("erro do protocolo sem recibo em %s", (tool, escreve) => {
      it.each([["forbidden", "unauthorized"], ["rate_limited", "rate_limited"], ["invalid_request", undefined]])("%s com not_applied: recusa, sem consultar o recibo, e a seguinte também", async (code, motivo) => {
        const crm = responde(tool, () => erroSemRecibo(code));
        const agenda = cliente(crm);
        for (let vez = 0; vez < 2; vez += 1) {
          const error = await rejeita(escreve(agenda), "refused", "other");
          expect(error.failure).toBe(motivo);
          expect(error.trace).toEqual({ idempotencyKey: CHAVE });
        }
        expect(nomes(crm)).not.toContain("desklabs_get_receipt");
      });

      it("com uma tentativa anterior sem resposta, ela ainda pode gravar: continua incerto", async () => {
        const agenda = cliente(responde(tool, () => json({}, 502), () => erroSemRecibo("forbidden")));
        for (let vez = 0; vez < 3; vez += 1) await rejeita(escreve(agenda), "uncertain");
      });

      it("a anterior respondida, embora incerta, não segura a recusa", async () => {
        const agenda = cliente(responde(tool, () => new Response("{}", { status: 502, headers: { "x-request-id": "req-1" } }), () => erroSemRecibo("forbidden")));
        await rejeita(escreve(agenda), "uncertain");
        await rejeita(escreve(agenda), "refused", "other");
      });

      it.each<[string, () => Reply]>([
        ["idempotency_conflict só no erro: a chave já foi usada, e quem a usou pode ter gravado", () => erroSemRecibo("idempotency_conflict")],
        ["outcome unknown", () => erroSemRecibo("forbidden", "unknown")],
        ["erro sem outcome", () => ({ result: { content: [], isError: true, _meta: { "desklabs.protocol/error": { code: "forbidden" } } } })],
        ["um recibo que diz que não se sabe vale mais que o erro", () => erroSemRecibo("forbidden", "not_applied", { "desklabs.protocol/receipt": recibo({ state: "working", outcome: "unknown" }) })],
      ])("%s: incerto", async (_label, resposta) => {
        await rejeita(escreve(cliente(responde(tool, resposta))), "uncertain");
      });
    });

    describe.each(ESCRITAS)("%s: a resposta boa com um recibo que não a confirma", (tool, escreve) => {
      const comRecibo = (extra: Record<string, unknown>, consulta: () => unknown) =>
        crmFalso({
          tools: { desklabs_get_receipt: consulta, crm_list_appointments: () => ({ compromissos: [], proximo: null }) },
          meta: (name) => (name === tool ? { _meta: { "desklabs.protocol/receipt": recibo(extra) } } : undefined),
        });
      const NAO_SEI = { state: "working", outcome: "unknown", resource: undefined };

      it("unknown: não é sucesso, consulta o recibo e continua incerto", async () => {
        const crm = comRecibo(NAO_SEI, achado(NAO_SEI));
        await rejeita(escreve(cliente(crm)), "uncertain");
        expect(nomes(crm)).toContain("desklabs_get_receipt");
      });

      it("unknown, e o recibo guardado já diz que gravou: sucesso, provado pelo recibo", async () => {
        expect(await escreve(cliente(comRecibo(NAO_SEI, achado())))).toMatchObject({ trace: { settledBy: "receipt" } });
      });

      it("not_applied: vale o recibo, e nada foi gravado", async () => {
        await rejeita(escreve(cliente(comRecibo({ state: "rejected", outcome: "not_applied", resource: undefined }, achado(NAO_SEI)))), "refused", "other");
      });
    });

    describe.each(ESCRITAS)("%s: a repetição de uma escrita incerta", (tool, escreve) => {
      /** A escrita nunca responde; a consulta nada prova, e o manifesto declara `idempotency`. */
      const mudo = (idempotency: unknown, consulta: () => unknown = NAO_PROVA) =>
        crmFalso({
          tools: {
            desklabs_get_receipt: consulta,
            crm_list_appointments: () => ({ compromissos: [], proximo: null }),
            ...(idempotency !== undefined && { desklabs_get_manifest: () => ({ capabilities: [{ tool: "outra", idempotency: { honored: true } }, { tool, idempotency }] }) }),
          },
          quebra: (name) => (name === tool ? json({}, 502) : undefined),
        });
      const envios = (crm: ReturnType<typeof crmFalso>) => nomes(crm).filter((name) => name === tool).length;

      it.each<[string, unknown, number]>([
        ["declara que não honra a chave: não reenvia", { honored: false }, 1],
        ["declara que honra: reenvia com a mesma chave", { honored: true, ttl_seconds: 86400 }, 2],
        ["não tem manifesto: como antes", undefined, 2],
      ])("o CRM %s", async (_label, idempotency, esperado) => {
        const crm = mudo(idempotency);
        const agenda = cliente(crm);
        await rejeita(escreve(agenda), "uncertain");
        await rejeita(escreve(agenda), "uncertain");
        expect(envios(crm)).toBe(esperado);
      });

      it("sem reenviar, o recibo ainda resolve", async () => {
        let consultas = 0;
        const crm = mudo({ honored: false }, () => ((consultas += 1) === 1 ? NAO_PROVA() : achado()()));
        const agenda = cliente(crm);
        await rejeita(escreve(agenda), "uncertain");
        expect(await escreve(agenda)).toMatchObject({ trace: { settledBy: "receipt" } });
        expect(envios(crm)).toBe(1);
      });
    });

    /** A primeira remarcação estoura o prazo; a segunda recebe `resposta`. */
    const depoisDoSilencio = (resposta: () => Reply, consulta: () => unknown) => {
      let tentativas = 0;
      return crmFalso({
        requestId: "req-2",
        tools: { desklabs_get_receipt: consulta, crm_list_appointments: () => ({ compromissos: [], proximo: null }) },
        quebra: (tool, signal) => (tool !== "crm_reschedule_appointment" ? undefined : (tentativas += 1) === 1 ? drippingPings(signal) : resposta()),
      });
    };

    it("a repetição respondida não faz a ausência provar a primeira tentativa, que ficou sem resposta", async () => {
      const crm = depoisDoSilencio(
        () => ({ result: { content: [{ type: "text", text: "x" }], isError: true } }),
        () => ({ found: false, absence_is_proof: true }),
      );
      const agenda = cliente(crm, { timeoutSeconds: 0.2 });
      await rejeita(agenda.reschedule(REMARCAR), "uncertain");
      await rejeita(agenda.reschedule(REMARCAR), "uncertain");
    });

    it("a repetição recusada na porta (HTTP 4xx) não prova nada sobre a primeira tentativa: continua incerto", async () => {
      const crm = depoisDoSilencio(
        () => json({}, 429),
        () => ({ found: false, absence_is_proof: false }),
      );
      const agenda = cliente(crm, { timeoutSeconds: 0.2 });
      await rejeita(agenda.reschedule(REMARCAR), "uncertain");
      await rejeita(agenda.reschedule(REMARCAR), "uncertain");
    });

    it("a consulta que não responde fica no prazo dela, e sobra tempo para a leitura da agenda", async () => {
      const { clock, after } = relogio();
      const crm = crmFalso({
        tools: { crm_list_appointments: () => ({ compromissos: [], proximo: null }) },
        quebra: (tool, signal) => (tool === "crm_reschedule_appointment" ? (after(5000, json({}, 502))() as Response) : tool === "desklabs_get_receipt" ? drippingPings(signal, 100) : undefined),
      });
      const started = performance.now();
      await rejeita(cliente(crm, { timeoutSeconds: 10 }, clock).reschedule(REMARCAR), "uncertain");
      // Sobravam 5 s; a consulta fica com no máximo 2.
      expect(performance.now() - started).toBeLessThan(3500);
      expect(nomes(crm).at(-1)).toBe("crm_list_appointments");
    });

    /** A escrita não responde e estoura o prazo dela: sobrou, do 1 s da operação, tempo para consultar o recibo? */
    async function sobrouParaConsultar(baseUrl: string): Promise<boolean> {
      const crm = crmFalso({ quebra: (tool, signal) => (tool === "crm_reschedule_appointment" ? drippingPings(signal, 100) : undefined) });
      const started = performance.now();
      await rejeita(cliente(crm, { baseUrl, timeoutSeconds: 1 }, { now: () => new Date(AGORA.getTime() + (performance.now() - started) * 1.02) }).reschedule(REMARCAR), "uncertain");
      return nomes(crm).includes("desklabs_get_receipt");
    }

    it("só o CRM que já mostrou falar o protocolo tem parte do prazo guardada para a consulta", async () => {
      const novo = "https://crm-novo.exemplo.com";
      // Antes do primeiro recibo, o CRM é tratado como antigo: a escrita fica com o prazo inteiro.
      expect(await sobrouParaConsultar(novo)).toBe(false);
      await cliente(crmFalso({ meta: () => ({ _meta: { "desklabs.protocol/receipt": recibo() } }) }), { baseUrl: novo }).book(MARCAR);
      expect(await sobrouParaConsultar(novo)).toBe(true);
      expect(await sobrouParaConsultar("https://crm-antigo.exemplo.com")).toBe(false);
    });
  });

  // O operador precisa separar credencial de rede: o motivo sai fechado, sem nada do que o CRM escreveu.
  describe("o motivo da falha, para o operador", () => {
    const LIVRES = "crm_find_free_slots";
    const semRede = () => Object.assign(new TypeError("fetch failed"), { cause: new Error("ECONNREFUSED 203.0.113.7") });
    it.each<[string, (signal: AbortSignal | undefined) => Reply, string | undefined]>([
      ["token revogado (401)", () => json({}, 401), "unauthorized"],
      ["papel ou escopo recusado (403)", () => json({}, 403), "unauthorized"],
      ["limite de chamadas (429)", () => json({}, 429), "rate_limited"],
      ["erro do CRM (5xx)", () => json({}, 503), "server_error"],
      ["prazo estourado", (signal) => drippingPings(signal), "timeout"],
      ["rede", () => { throw semRede(); }, "network"],
      ["resposta fora do protocolo", () => new Response("<html>"), undefined],
    ])("%s", async (_label, resposta, motivo) => {
      const crm = crmFalso({ quebra: (tool, signal) => (tool === LIVRES || tool === "crm_book_appointment" ? resposta(signal) : undefined) });
      const leitura = await cliente(crm, { timeoutSeconds: 0.2 }).freeSlots(JANELA).catch((error: unknown) => error);
      const escrita = await cliente(crm, { timeoutSeconds: 0.2 }).book(MARCAR).catch((error: unknown) => error);
      expect([(leitura as AgendaError).failure, (escrita as AgendaError).failure]).toEqual([motivo, motivo]);
    });

    it("o contato novo que não abre, e o prazo gasto antes do pedido, também dizem por quê", async () => {
      const semContato = { crm_search_contacts: () => ({ contacts: [], cursor: null, has_more: false }) };
      expect((await rejeita(cliente(crmFalso({ tools: semContato, abrir: () => json({}, 403) })).book(MARCAR), "unavailable")).failure).toBe("unauthorized");
      const { clock, after } = relogio();
      expect((await rejeita(cliente(crmFalso({ tools: { crm_list_event_types: after(10_000, TIPOS) } }), {}, clock).book(MARCAR), "unavailable")).failure).toBe("timeout");
    });

    it.each([["rate_limited", "rate_limited"], ["forbidden", "unauthorized"], ["unauthenticated", "unauthorized"], ["not_found", undefined]])("o recibo rejeitado com %s: o motivo vem do código dele", async (code, motivo) => {
      const recibo = { protocol_version: "0.1.0", receipt_id: CONTATO, idempotency_key: CHAVE, correlation_id: "call-1", state: "rejected", outcome: "not_applied", deduplicated: false, occurred_at: "2026-11-17T15:00:01Z", error: { code, retry: "same_key" } };
      const crm = crmFalso({
        quebra: (tool) => (tool === "crm_book_appointment" ? { result: { content: [{ type: "text", text: "x" }], isError: true, _meta: { "desklabs.protocol/receipt": recibo } } } : undefined),
      });
      expect((await rejeita(cliente(crm).book(MARCAR), "refused")).failure).toBe(motivo);
    });
  });

  describe("compromissos de quem está na linha", () => {
    const CONSULTAR = { callerE164: QUEM_LIGOU, callId: "call-1" };

    it("acha o contato, lê a agenda dele do agora em diante e deixa de fora o desmarcado", async () => {
      const crm = crmFalso();

      const lista = await cliente(crm).upcoming(CONSULTAR);

      expect(lista).toEqual({
        appointments: [
          { id: COMPROMISSO, startsAt: "2026-11-19T17:00:00+00:00", endsAt: "2026-11-19T18:00:00+00:00", timezone: "America/Sao_Paulo", awaitingConfirmation: false },
          { id: "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c66", startsAt: "2026-11-24T12:00:00+00:00", endsAt: "2026-11-24T13:00:00+00:00", timezone: "America/Sao_Paulo", awaitingConfirmation: true },
        ],
        hasMore: false,
      });
      const listagem = crm.chamadas().find((chamada) => chamada.tool === "crm_list_appointments");
      expect(listagem?.args).toEqual({ contact_id: CONTATO, de: "2026-11-17T15:00:00.000Z", ate: "2027-01-16T15:00:00.000Z", limite: 10 });
    });

    it("número que a agenda não conhece: lista vazia, e nenhum contato é criado", async () => {
      const crm = crmFalso({ tools: { crm_search_contacts: () => ({ contacts: [], cursor: null, has_more: false }) } });

      expect(await cliente(crm).upcoming(CONSULTAR)).toEqual({ appointments: [], hasMore: false });
      expect(crm.aberturas).toEqual([]);
      expect(crm.chamadas().map((chamada) => chamada.tool)).toEqual(["crm_search_contacts"]);
    });

    it("mais compromissos do que vieram: hasMore", async () => {
      const crm = crmFalso({ tools: { crm_list_appointments: () => ({ ...COMPROMISSOS, proximo: "cursor-2" }) } });

      expect((await cliente(crm).upcoming(CONSULTAR)).hasMore).toBe(true);
    });

    it.each<[string, Partial<CrmFalsoOptions>, AgendaErrorKind, AgendaRefusal?]>([
      ["recusa do CRM vem como lista vazia com motivo, e não é \"sem compromisso\"", { tools: { crm_list_appointments: () => ({ compromissos: [], motivo: "erro_interno", mensagem: "x" }) } }, "refused", "other"],
      ["mais de um contato com o número", { tools: { crm_search_contacts: () => ({ contacts: [contato(CONTATO, QUEM_LIGOU), contato(OUTRO_CONTATO, QUEM_LIGOU)], cursor: null, has_more: false }) } }, "refused", "ambiguous_contact"],
      ["resposta fora da forma", { tools: { crm_list_appointments: () => ({ lista: [] }) } }, "unavailable"],
    ])("%s: rejeita", async (_label, options, kind, refusal) => {
      await rejeita(cliente(crmFalso(options)).upcoming(CONSULTAR), kind, refusal);
    });
  });

  describe("marcar o horário pedido", () => {
    const PEDIDO = { serviceType: "Visita de orçamento", day: "2026-11-19", time: "14:00", callerE164: QUEM_LIGOU, callId: "call-1", agentId: AGENTE };
    const OCUPADO = {
      marcado: false,
      motivo: "horario_indisponivel",
      mensagem: "14:00 não está livre em 2026-11-19, e NADA foi marcado.",
      horarios: [{ dia: "2026-11-19", inicio: "2026-11-19T19:00:00.000Z", fim: "2026-11-19T20:00:00.000Z", quando: "Qui 19/11 às 16:00" }],
      total_de_horarios: 1,
      ha_mais: false,
      fuso_da_regra: "America/Sao_Paulo",
      publicou_horarios: true,
      fuso_suposto: false,
      fontes_defasadas: [],
      agenda_externa_nunca_lida: false,
    };

    it("acha o tipo e o contato, e confere e marca numa chamada, com a chave de idempotência e o dia e a hora como vieram", async () => {
      const crm = crmFalso();

      expect(await cliente(crm).bookAt(PEDIDO)).toEqual({
        booked: true,
        appointment: { id: COMPROMISSO, startsAt: "2026-11-19T17:00:00+00:00", awaitingConfirmation: false },
        trace: { idempotencyKey: CHAVE, appointmentId: COMPROMISSO },
      });
      const marcacao = crm.chamadas().find((chamada) => chamada.tool === "crm_find_and_book_appointment");
      expect(marcacao?.args).toEqual({ event_type_slug: "visita-de-orcamento", dia: "2026-11-19", horario: "14:00", contact_id: CONTATO });
      expect(marcacao?.headers["idempotency-key"]).toBe(CHAVE);
    });

    it("horário ocupado: nada marcado, e os livres do mesmo dia voltam no fuso da agenda", async () => {
      const crm = crmFalso({ tools: { crm_find_and_book_appointment: () => OCUPADO } });

      expect(await cliente(crm).bookAt(PEDIDO)).toEqual({
        booked: false,
        timezone: "America/Sao_Paulo",
        alternatives: [{ startsAt: "2026-11-19T19:00:00.000Z", endsAt: "2026-11-19T20:00:00.000Z" }],
        trace: { idempotencyKey: CHAVE },
      });
    });

    it("horário ocupado numa agenda externa nunca lida: a alternativa marcada em seguida é dita como a equipe confirma", async () => {
      const crm = crmFalso({ tools: { crm_find_and_book_appointment: () => ({ ...OCUPADO, agenda_externa_nunca_lida: true }) } });
      const agenda = cliente(crm);

      await agenda.bookAt(PEDIDO);
      const marcado = await agenda.book({ serviceType: PEDIDO.serviceType, startsAt: "2026-11-19T19:00:00.000Z", callerE164: QUEM_LIGOU, callId: PEDIDO.callId, agentId: AGENTE });

      expect(marcado.awaitingConfirmation).toBe(true);
    });

    it.each<[string, Record<string, unknown>, boolean]>([
      ["agenda conferida", { agenda_externa_nunca_lida: false }, false],
      ["agenda externa nunca lida", { agenda_externa_nunca_lida: true }, true],
      ["o CRM não sabe, e omite o campo", {}, true],
      ["conferida, mas o atendimento pede aprovação", { agenda_externa_nunca_lida: false, aguarda_confirmacao: true }, true],
    ])("%s: a fala da marcação", async (_label, campos, awaiting) => {
      const crm = crmFalso({ tools: { crm_find_and_book_appointment: () => ({ ...MARCADO, ...campos }) } });

      expect(await cliente(crm).bookAt(PEDIDO)).toMatchObject({ booked: true, appointment: { awaitingConfirmation: awaiting } });
    });

    it.each<[string, Record<string, unknown>, RegExp, RegExp]>([
      ["com a mesma ressalva", { agenda_externa_nunca_lida: true }, /a equipe ainda confirma/, /Horário marcado/],
      ["sem o campo (marcação gravada por um CRM anterior)", {}, /a equipe ainda confirma/, /Horário marcado/],
      ["com a agenda conferida", { agenda_externa_nunca_lida: false }, /Horário marcado/, /a equipe ainda confirma/],
    ])("a resposta se perde e o pedido repetido volta %s: o mesmo compromisso e o texto certo ao agente", async (_label, campos, diz, naoDiz) => {
      let vezes = 0;
      const crm = crmFalso({
        tools: { crm_find_and_book_appointment: () => ({ ...MARCADO, ...campos }) },
        quebra: (tool) => (tool === "crm_find_and_book_appointment" && (vezes += 1) === 1 ? json({}, 502) : undefined),
      });
      const agenda = cliente(crm);
      // Outro horário consultado e conferido na mesma ligação não serve de prova para este.
      await agenda.freeSlots({ ...JANELA, serviceType: "consulta" });
      const marcarPedido = createAgendaMarcarPedido({ agenda });
      const ctx = { ...contextoDaAgenda(), callId: "call-1" };
      const input = { service_type: PEDIDO.serviceType, day: PEDIDO.day, time: PEDIDO.time, confirmed: true };

      const primeira = await marcarPedido.run(input, ctx);
      expect(primeira).toMatchObject({ ok: false, outcome: "unknown" });
      const segunda = await marcarPedido.run(input, ctx);

      expect(segunda).toMatchObject({ ok: true, data: { appointmentId: COMPROMISSO } });
      expect(segunda.message).toMatch(diz);
      expect(segunda.message).not.toMatch(naoDiz);
      const escritas = crm.chamadas().filter(({ tool }) => tool === "crm_find_and_book_appointment");
      expect(new Set(escritas.map(({ headers }) => headers["idempotency-key"])).size).toBe(1);
    });

    it.each<[string, Partial<CrmFalsoOptions>, AgendaErrorKind, AgendaRefusal?]>([
      ["dia que já passou", { tools: { crm_find_and_book_appointment: () => ({ ...OCUPADO, motivo: "data_no_passado" }) } }, "refused", "in_the_past"],
      ["agenda sem horário publicado", { tools: { crm_find_and_book_appointment: () => ({ marcado: false, horarios: [], motivo: "agenda_sem_responsavel", mensagem: "x" }) } }, "refused", "not_published"],
      ["prazo estourado na escrita", { quebra: (tool, signal) => (tool === "crm_find_and_book_appointment" ? drippingPings(signal) : undefined) }, "uncertain"],
      ["resposta fora da forma", { tools: { crm_find_and_book_appointment: () => ({ marcado: true }) } }, "uncertain"],
    ])("%s: rejeita", async (_label, options, kind, refusal) => {
      await rejeita(cliente(crmFalso(options), { timeoutSeconds: 0.2 }).bookAt(PEDIDO), kind, refusal);
    });
  });

  it("cada cliente fala com o CRM e o token da própria configuração", async () => {
    const crm = crmFalso();

    await cliente(crm, { token: "dsk_org_a" }).freeSlots(JANELA);
    await cliente(crm, { token: "dsk_org_b" }).freeSlots(JANELA);

    const tokens = new Set(crm.mcp.requests.map((request) => request.headers.authorization));
    expect(tokens).toEqual(new Set(["Bearer dsk_org_a", "Bearer dsk_org_b"]));
  });

  it("CRM em endereço privado: a guarda recusa, e nada sai", async () => {
    const crm = crmFalso();

    await rejeita(cliente(crm, { baseUrl: "http://10.0.0.5" }).freeSlots(JANELA), "unavailable");
    expect(crm.mcp.requests).toEqual([]);
  });
});
