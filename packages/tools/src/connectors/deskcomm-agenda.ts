import { randomUUID } from "node:crypto";
import { type Clock, toE164 } from "@deskvoice/core";
import { z } from "zod";
import { callTool, McpHttpError, McpResponseTooLargeError, type McpEndpoint, type McpNet } from "../mcp/client";
import { safeFetch } from "../net/safe-fetch";
import {
  AgendaError,
  type AgendaAppointment,
  type AgendaClient,
  type AgendaFreeSlots,
  type AgendaRefusal,
  type AgendaSlot,
  type BookRequest,
  type FreeSlotsRequest,
  type RescheduleRequest,
  type AgendaUpcoming,
  type UpcomingRequest,
  type BookAtRequest,
  type BookAtResult,
} from "./agenda";

/**
 * O cliente da agenda do DeskcommCRM, pelo MCP do CRM (decisão
 * [`0022`](../../../../docs/decisions/0022-conector-com-o-deskcomm-pelo-mcp.md)).
 *
 * Fala com sete ferramentas do `/api/mcp` (`crm_list_event_types`, `crm_find_free_slots`,
 * `crm_search_contacts`, `crm_book_appointment`, `crm_find_and_book_appointment`,
 * `crm_reschedule_appointment`, `crm_list_appointments`) e com uma rota REST,
 * `POST /api/v1/conversations/open-with-contact`, só para criar o contato de um número novo. Toda
 * resposta passa por Zod e é traduzida: o campo `mensagem` do CRM, escrito para o modelo de lá, não
 * sai daqui.
 *
 * O formato das respostas foi lido no código do CRM (`lib/mcp/tools/agendamento.ts` e
 * `lib/mcp/tools/contacts.ts`, `main` em `ee3b3290`) e medido num CRM de verdade em 24/11/2026 para
 * `crm_list_event_types`, `crm_find_free_slots` (agenda sem horário publicado e tipo desconhecido) e
 * `crm_search_contacts`. A forma de uma lista com horários, da marcação e da remarcação vem só da
 * leitura do código.
 */

/** Onde fica o CRM e com que token. O token é `dsk_…`, com `mcp:read` e `mcp:write`. */
export interface DeskcommAgendaConfig {
  /** O endereço do CRM, sem caminho: `https://crm.exemplo.com`. */
  baseUrl: string;
  token: string;
  /** O canal por onde o CRM cria a conversa de um contato novo. Ausente: a regra do CRM escolhe. */
  channelSessionId?: string;
  /**
   * O prazo de cada operação (`freeSlots`, `book`, `reschedule`), somados todos os pedidos dela ao CRM.
   * Ausente: `DESKCOMM_AGENDA_OPERATION_TIMEOUT_SECONDS`.
   */
  timeoutSeconds?: number;
}

export interface DeskcommAgendaDeps {
  clock: Clock;
  net?: McpNet;
  /** A chave de idempotência de cada escrita nova. O CRM só aceita UUID. Em teste, fixa. */
  newIdempotencyKey?: () => string;
}

/**
 * O prazo de uma operação inteira, e não de cada pedido. Uma marcação faz de três a seis pedidos em
 * série (tipos, até três páginas de busca, às vezes a criação do contato, e a marcação), e quem ligou
 * está esperando na linha depois da fala de espera. Um relógio só por operação: cada pedido herda o
 * que sobra dele. Proposta a confirmar com a latência medida do `/api/mcp`.
 */
export const DESKCOMM_AGENDA_OPERATION_TIMEOUT_SECONDS = 10;

/** Quantos dias o CRM olha, no máximo, numa consulta (`MAXIMO_DE_DIAS` do CRM). */
const MAX_DAYS_AHEAD = 62;
/** Quantos horários o CRM devolve, no máximo, numa consulta (`HORARIOS_MAX` do CRM). */
const MAX_SLOTS = 50;
/** Quantas páginas da busca de contato são lidas antes de desistir de escolher. */
const MAX_CONTACT_PAGES = 3;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/**
 * O teto de cada resposta do CRM, no lugar dos 16 KB da `safeFetch`. Num serviço com salas, o CRM manda,
 * além dos horários pedidos, uma linha por horário da grade, livre ou não, e o `limite` não a encurta: com
 * duas salas e grade de 30 minutos, 16 KB num dia e 75 KB em sete (medido em 29/12/2026).
 */
const MAX_RESPONSE_BYTES = 128 * 1024;
/** Quantas vezes uma consulta de horários vai ao CRM: a que não coube volta com menos dias, e o resto vem em pedaços. */
const MAX_WINDOW_REQUESTS = 6;

// As formas que o CRM devolve. `looseObject`: campo novo do lado de lá não quebra o cliente; campo
// que falta, sim.
const refusalShape = z.looseObject({ motivo: z.string(), resultado_incerto: z.boolean().optional() });

const eventTypesShape = z.looseObject({
  tipos: z.array(z.looseObject({ slug: z.string().min(1), nome: z.string(), precisa_confirmacao: z.boolean() })),
});

const freeSlotsShape = z.looseObject({
  horarios: z.array(z.looseObject({ inicio: z.iso.datetime({ offset: true }), fim: z.iso.datetime({ offset: true }) })),
  ha_mais: z.boolean(),
  fuso_da_regra: z.string().min(1),
  publicou_horarios: z.boolean(),
  fuso_suposto: z.boolean(),
  agenda_externa_nunca_lida: z.boolean(),
});

const contactsShape = z.looseObject({
  contacts: z.array(z.looseObject({ id: z.uuid(), phone: z.string().nullable() })),
  cursor: z.string().nullable().optional(),
  has_more: z.boolean().optional(),
});

const appointmentShape = z.looseObject({ id: z.uuid(), starts_at: z.iso.datetime({ offset: true }) });

const bookedShape = z.looseObject({
  marcado: z.literal(true),
  compromisso: appointmentShape,
  aguarda_confirmacao: z.boolean(),
});

const rescheduledShape = z.looseObject({
  remarcado: z.literal(true),
  // Remarcar para o mesmo horário devolve só `{ id, inalterado: true }`.
  compromisso: z.union([appointmentShape.extend({ status: z.string().optional() }), z.looseObject({ id: z.uuid(), inalterado: z.literal(true) })]),
});

/** As situações em que o compromisso ainda vai acontecer. `cancelled`, `completed` e `no_show` ficam de fora. */
const STILL_ON = new Set(["pending", "confirmed"]);
/**
 * Até onde a busca dos compromissos olha. O CRM aceita até 62 dias por consulta; 60 deixa margem para
 * o relógio dos dois lados não concordar no segundo.
 */
const UPCOMING_DAYS = 60;
/** Quantos compromissos vêm, no máximo. Ao telefone ninguém lê mais que isso. */
const MAX_UPCOMING = 10;

const upcomingShape = z.looseObject({
  compromissos: z.array(
    z.looseObject({
      id: z.uuid(),
      inicio: z.iso.datetime({ offset: true }),
      fim: z.iso.datetime({ offset: true }),
      fuso: z.string().min(1),
      situacao: z.string(),
      tipo: z.looseObject({ slug: z.string() }).nullish().catch(undefined),
    }),
  ),
  proximo: z.string().nullable().optional(),
});

/** `crm_find_and_book_appointment` com o horário ocupado: nada marcado, e os livres do mesmo dia. */
const notFreeShape = z.looseObject({
  marcado: z.literal(false),
  motivo: z.literal("horario_indisponivel"),
  horarios: z.array(z.looseObject({ inicio: z.iso.datetime({ offset: true }), fim: z.iso.datetime({ offset: true }) })),
  fuso_da_regra: z.string().min(1),
  fuso_suposto: z.boolean(),
  agenda_externa_nunca_lida: z.boolean(),
});

/**
 * A marcação de `crm_find_and_book_appointment` diz se a agenda externa nunca foi lida quando marcou. Sem o
 * campo, o CRM não sabe (a repetição de uma marcação gravada por uma versão anterior dele): não é `false`.
 */
const bookedAtShape = bookedShape.extend({ agenda_externa_nunca_lida: z.boolean().optional() });

const openedShape = z.looseObject({ data: z.looseObject({ contact_id: z.uuid() }) });

/** O código de recusa do CRM, traduzido. O que não está aqui vira `other`. */
const REFUSALS: Readonly<Record<string, AgendaRefusal>> = {
  tipo_desconhecido: "unknown_service",
  agenda_tipo_desativado: "unknown_service",
  agenda_tipo_de_sistema_externo: "unknown_service",
  agenda_sem_responsavel: "not_published",
  agenda_horario_indisponivel: "slot_unavailable",
  agenda_fora_da_jornada: "slot_unavailable",
  horario_indisponivel: "slot_unavailable",
  not_found: "appointment_not_found",
  data_no_passado: "in_the_past",
  agenda_autoridade_externa: "appointment_not_found",
};

/** Recusas em que a escrita pode ter acontecido: a mesma chave ainda corre, ou outro sistema não confirmou. */
const UNCERTAIN = new Set(["idempotency_in_progress", "agenda_amigo_unconfirmed"]);

/** Tira acento e caixa: "Visita de Orçamento" e "visita de orcamento" são o mesmo atendimento. */
const fold = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .trim()
    .toLowerCase();

export function createDeskcommAgendaClient(config: DeskcommAgendaConfig, deps: DeskcommAgendaDeps): AgendaClient {
  const base = new URL(config.baseUrl);
  const operationMs = (config.timeoutSeconds ?? DESKCOMM_AGENDA_OPERATION_TIMEOUT_SECONDS) * 1000;
  const endpoint: Omit<McpEndpoint, "timeoutSeconds"> = {
    slug: "deskcomm",
    url: new URL("/api/mcp", base).toString(),
    headerName: "Authorization",
    secret: `Bearer ${config.token}`,
  };
  const net: McpNet = { ...deps.net, maxBytes: MAX_RESPONSE_BYTES };
  const newKey = deps.newIdempotencyKey ?? randomUUID;
  /**
   * Os horários que esta agenda ofereceu com ela conferida por inteiro, por ligação, atendimento e instante.
   * A marcação e a remarcação não dizem se a agenda externa já foi lida: só este horário, deste atendimento,
   * consultado nesta ligação, permite dizer que está reservado. Sem isso, "a equipe confirma".
   */
  const checkedSlots = new Set<string>();
  /** O atendimento de cada compromisso que esta agenda marcou ou listou, para conferir a remarcação dele. */
  const serviceByAppointment = new Map<string, string>();
  /**
   * A última escrita de resultado incerto, por ligação e por alvo. Repetir o MESMO pedido enquanto ele
   * está incerto é a mesma operação: leva a mesma chave e o mesmo corpo, e o CRM devolve o recibo em vez
   * de gravar duas vezes. Gravou, ou o pedido mudou: é operação nova, com chave nova. Por isso a chave
   * não sai de um hash dos argumentos: sexta, segunda e sexta de novo são três intenções, e a terceira
   * receberia o recibo da primeira sem mover nada.
   */
  const uncertainWrites = new Map<string, { identity: string; key: string; args: Record<string, unknown> }>();
  /** O relógio de uma operação: o instante em que ela acaba, pelo `Clock`. */
  const startOperation = (): number => deps.clock.now().getTime() + operationMs;
  /**
   * O que sobra do prazo da operação, em milissegundos: é o prazo do pedido seguinte. Acabou: o pedido
   * não sai, e a operação é `unavailable` (nada foi enviado por ele).
   */
  const remainingMs = (deadline: number, name: string): number => {
    const remaining = deadline - deps.clock.now().getTime();
    if (remaining <= 0) throw new AgendaError("unavailable", `operation deadline passed before ${name}`);
    return remaining;
  };

  const slotKey = (callId: string, slug: string, startsAt: string): string => `${callId}|${slug}|${new Date(startsAt).getTime()}`;
  const rememberSlots = (callId: string, slug: string, slots: readonly { startsAt: string }[], provisional: boolean): void => {
    for (const { startsAt } of slots) {
      const key = slotKey(callId, slug, startsAt);
      checkedSlots.delete(key);
      if (!provisional) checkedSlots.add(key);
    }
    while (checkedSlots.size > 5000) checkedSlots.delete(checkedSlots.values().next().value as string);
  };
  const rememberService = (appointmentId: string, slug: string): void => {
    serviceByAppointment.set(appointmentId, slug);
    if (serviceByAppointment.size > 500) serviceByAppointment.delete(serviceByAppointment.keys().next().value as string);
  };
  /** O horário novo de um compromisso foi conferido nesta ligação, para o atendimento dele? */
  const rescheduleChecked = (request: RescheduleRequest): boolean => {
    const slug = serviceByAppointment.get(request.appointmentId);
    return slug !== undefined && checkedSlots.has(slotKey(request.callId, slug, request.startsAt));
  };

  /**
   * Chama uma ferramenta e devolve o JSON da resposta. `isError` do MCP e resposta que não é JSON são
   * `unavailable` numa leitura e `uncertain` numa escrita: o CRM pode ter gravado antes de falhar.
   */
  async function call(deadline: number, name: string, args: Record<string, unknown>, writing = false, headers: Record<string, string> = {}): Promise<unknown> {
    const timeoutSeconds = remainingMs(deadline, name) / 1000;
    const result = await callTool({ ...endpoint, timeoutSeconds }, name, args, net, headers);
    const failed = writing ? "uncertain" : "unavailable";
    if (result.isError) throw new AgendaError(failed, `${name} answered isError`);
    try {
      return JSON.parse(result.text) as unknown;
    } catch {
      throw new AgendaError(failed, `${name} answered something that is not JSON`);
    }
  }

  /**
   * Uma escrita, com a identidade dela. `target` é o que a operação muda, dentro da ligação; `identity`
   * é o pedido, sem depender de como o instante foi escrito.
   *
   * A chave vai só no cabeçalho. Um CRM anterior à 1.128.0 a aceita e a ignora na remarcação: lá a
   * repetição não tem proteção do servidor, e por isso o cliente nunca repete por conta própria.
   */
  async function write<T>(
    deadline: number,
    name: string,
    target: string,
    identity: string,
    args: Record<string, unknown>,
    read: (payload: unknown, repeated: boolean) => T,
  ): Promise<T> {
    const slot = `${name}|${target}`;
    const pending = uncertainWrites.get(slot);
    const repeated = pending?.identity === identity;
    const operation = repeated ? pending : { identity, key: newKey(), args };
    try {
      const result = await guard(true, async () => read(await call(deadline, name, operation.args, true, { "Idempotency-Key": operation.key }), repeated));
      uncertainWrites.delete(slot);
      return result;
    } catch (error) {
      if (error instanceof AgendaError && error.kind === "uncertain") {
        uncertainWrites.delete(slot);
        uncertainWrites.set(slot, operation);
        if (uncertainWrites.size > 500) uncertainWrites.delete(uncertainWrites.keys().next().value as string);
      }
      throw error;
    }
  }

  /**
   * O compromisso já está no horário pedido? Só uma leitura, com o que sobrou do prazo: serve em qualquer
   * versão do CRM e não repete efeito. Achou: a remarcação aconteceu. Não achou, ou a leitura falhou: não
   * prova nada (a escrita pode ainda estar correndo), e o resultado segue incerto.
   */
  async function rescheduledTo(deadline: number, appointmentId: string, startsAt: string): Promise<AgendaAppointment | null> {
    const at = new Date(startsAt).getTime();
    try {
      const payload = await call(deadline, "crm_list_appointments", {
        de: new Date(at).toISOString(),
        ate: new Date(at + 60_000).toISOString(),
        limite: MAX_SLOTS,
      });
      const parsed = upcomingShape.safeParse(payload);
      if (!parsed.success) return null;
      const found = parsed.data.compromissos.find(
        (appointment) => appointment.id === appointmentId && new Date(appointment.inicio).getTime() === at && STILL_ON.has(appointment.situacao),
      );
      return found === undefined ? null : { id: found.id, startsAt: found.inicio, awaitingConfirmation: found.situacao === "pending" };
    } catch {
      // A conferência é o melhor esforço: quem chama já tem o erro da escrita, e é ele que vale.
      return null;
    }
  }

  /** A resposta que não é a forma boa: recusa conhecida, ou fora da forma. */
  function refusalOf(name: string, payload: unknown, writing: boolean): AgendaError {
    const refusal = refusalShape.safeParse(payload);
    if (!refusal.success) return new AgendaError(writing ? "uncertain" : "unavailable", `${name} answered out of shape`);
    const { motivo, resultado_incerto } = refusal.data;
    if (writing && (resultado_incerto === true || UNCERTAIN.has(motivo))) {
      return new AgendaError("uncertain", `${name} refused with ${motivo}, result uncertain`);
    }
    return new AgendaError("refused", `${name} refused with ${motivo}`, REFUSALS[motivo] ?? "other");
  }

  /** O tipo de atendimento pelo nome que o operador escreveu, ou pelo slug. */
  async function serviceOf(deadline: number, serviceType: string): Promise<{ slug: string; needsConfirmation: boolean }> {
    const payload = await call(deadline, "crm_list_event_types", {});
    const parsed = eventTypesShape.safeParse(payload);
    if (!parsed.success) throw new AgendaError("unavailable", "crm_list_event_types answered out of shape");
    const wanted = fold(serviceType);
    const found = parsed.data.tipos.find((type) => fold(type.slug) === wanted || fold(type.nome) === wanted);
    if (!found) throw new AgendaError("refused", "service type not found in crm_list_event_types", "unknown_service");
    return { slug: found.slug, needsConfirmation: found.precisa_confirmacao };
  }

  /**
   * O contato de quem ligou. A busca do CRM casa por trecho, então só vale o telefone igual depois de
   * normalizado. Um contato: esse. Nenhum: cria pelo `open-with-contact`. Mais de um: recusa.
   */
  async function contactOf(deadline: number, callerE164: string): Promise<string> {
    return (await existingContactOf(deadline, callerE164)) ?? createContact(deadline, callerE164);
  }

  /** O contato que já existe com o número de quem ligou, ou `null`. Nunca cria. */
  async function existingContactOf(deadline: number, callerE164: string): Promise<string | null> {
    const matches = new Set<string>();
    let cursor: string | undefined;
    for (let page = 1; ; page += 1) {
      const payload = await call(deadline, "crm_search_contacts", { query: callerE164, limit: MAX_SLOTS, ...(cursor !== undefined && { cursor }) });
      const parsed = contactsShape.safeParse(payload);
      if (!parsed.success) throw new AgendaError("unavailable", "crm_search_contacts answered out of shape");
      for (const contact of parsed.data.contacts) {
        if (contact.phone !== null && toE164(contact.phone) === callerE164) matches.add(contact.id);
      }
      if (matches.size > 1) throw new AgendaError("refused", "more than one contact with the caller number", "ambiguous_contact");
      const next = parsed.data.has_more === true ? parsed.data.cursor : null;
      if (next === null || next === undefined) break;
      // Páginas demais: um contato igual pode estar além delas, e criar outro seria duplicar.
      if (page === MAX_CONTACT_PAGES) throw new AgendaError("refused", "too many partial matches for the caller number", "ambiguous_contact");
      cursor = next;
    }
    const [only] = matches;
    return only ?? null;
  }

  async function createContact(deadline: number, callerE164: string): Promise<string> {
    const timeoutMs = remainingMs(deadline, "open-with-contact");
    const response = await safeFetch(
      new URL("/api/v1/conversations/open-with-contact", base).toString(),
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` },
        body: JSON.stringify({ phone_number: callerE164, ...(config.channelSessionId !== undefined && { channel_session_id: config.channelSessionId }) }),
      },
      { ...net, timeoutMs, redirect: "error" },
    );
    if (!response.ok) throw new AgendaError("unavailable", `open-with-contact answered HTTP ${response.status}`);
    let payload: unknown;
    try {
      payload = JSON.parse(response.body) as unknown;
    } catch {
      throw new AgendaError("unavailable", "open-with-contact answered something that is not JSON");
    }
    const parsed = openedShape.safeParse(payload);
    if (!parsed.success) throw new AgendaError("unavailable", "open-with-contact answered out of shape");
    return parsed.data.data.contact_id;
  }

  return {
    async freeSlots(request: FreeSlotsRequest): Promise<AgendaFreeSlots> {
      const deadline = startOperation();
      return guard(false, async () => {
        const { slug } = await serviceOf(deadline, request.serviceType);
        const from = new Date(request.from).getTime();
        const to = new Date(request.to).getTime();
        const now = deps.clock.now().getTime();
        const found = new Map<number, AgendaSlot>();
        let timezone: string | undefined;
        let provisional = false;
        let hasMore = false;
        let start = Math.max(from, now);
        let maxDays = MAX_DAYS_AHEAD;
        for (let requests = 1; ; requests += 1) {
          const { period, until } = periodOf(now, start, to, maxDays);
          let agenda: z.infer<typeof freeSlotsShape>;
          try {
            const payload = await call(deadline, "crm_find_free_slots", { event_type_slug: slug, ...period, limite: MAX_SLOTS - found.size });
            const parsed = freeSlotsShape.safeParse(payload);
            if (!parsed.success) throw refusalOf("crm_find_free_slots", payload, false);
            agenda = parsed.data;
          } catch (error) {
            const tooLarge = error instanceof McpResponseTooLargeError;
            if (tooLarge && period.dias_a_frente > 1 && requests < MAX_WINDOW_REQUESTS) {
              maxDays = Math.ceil(period.dias_a_frente / 3);
              continue;
            }
            // O que já veio vale, e a lista diz que não está completa.
            if (timezone === undefined) throw error;
            hasMore = true;
            break;
          }
          if (!agenda.publicou_horarios) throw new AgendaError("refused", "schedule not published", "not_published");
          timezone = agenda.fuso_da_regra;
          provisional ||= agenda.fuso_suposto || agenda.agenda_externa_nunca_lida;
          hasMore ||= agenda.ha_mais;
          for (const slot of agenda.horarios) {
            const at = new Date(slot.inicio).getTime();
            if (at >= from && at < to) found.set(at, { startsAt: slot.inicio, endsAt: slot.fim });
          }
          if (until >= to) break;
          if (found.size >= MAX_SLOTS || requests >= MAX_WINDOW_REQUESTS) {
            hasMore = true;
            break;
          }
          // Uma hora de sobra: o "agora" do CRM pode estar um pouco atrás do nosso.
          start = until - HOUR_MS;
        }
        const slots = [...found.values()];
        rememberSlots(request.callId, slug, slots, provisional);
        return { timezone, slots, hasMore, provisional };
      });
    },

    async book(request: BookRequest): Promise<AgendaAppointment> {
      // Um relógio só para a marcação inteira: cada pedido herda o que sobra dele.
      const deadline = startOperation();
      const service = await guard(false, () => serviceOf(deadline, request.serviceType));
      const contactId = await guard(false, () => contactOf(deadline, request.callerE164));
      // Daqui em diante o pedido de escrita sai: falha que não é recusa é resultado incerto.
      return write(
        deadline,
        "crm_book_appointment",
        `${request.callId}|${contactId}`,
        `${service.slug}|${new Date(request.startsAt).getTime()}`,
        { event_type_slug: service.slug, starts_at: request.startsAt, contact_id: contactId },
        (payload) => {
          const parsed = bookedShape.safeParse(payload);
          if (!parsed.success) throw refusalOf("crm_book_appointment", payload, true);
          rememberService(parsed.data.compromisso.id, service.slug);
          return {
            id: parsed.data.compromisso.id,
            startsAt: parsed.data.compromisso.starts_at,
            awaitingConfirmation: parsed.data.aguarda_confirmacao || !checkedSlots.has(slotKey(request.callId, service.slug, request.startsAt)),
          };
        },
      );
    },

    async bookAt(request: BookAtRequest): Promise<BookAtResult> {
      const deadline = startOperation();
      const service = await guard(false, () => serviceOf(deadline, request.serviceType));
      const contactId = await guard(false, () => contactOf(deadline, request.callerE164));
      // A consulta e a marcação são uma chamada só do lado do CRM: daqui em diante é escrita.
      return write<BookAtResult>(
        deadline,
        "crm_find_and_book_appointment",
        `${request.callId}|${contactId}`,
        `${service.slug}|${request.day}|${request.time}`,
        { event_type_slug: service.slug, dia: request.day, horario: request.time, contact_id: contactId },
        (payload, repeated) => {
          const booked = bookedAtShape.safeParse(payload);
          if (booked.success) {
            rememberService(booked.data.compromisso.id, service.slug);
            return {
              booked: true,
              appointment: {
                id: booked.data.compromisso.id,
                startsAt: booked.data.compromisso.starts_at,
                awaitingConfirmation: booked.data.aguarda_confirmacao || booked.data.agenda_externa_nunca_lida !== false,
              },
            };
          }
          const notFree = notFreeShape.safeParse(payload);
          // O CRM confere a vaga antes de olhar a chave. Depois de um resultado incerto, "ocupado" pode ser a
          // própria marcação que gravou: oferecer outro horário deixaria a pessoa com dois compromissos.
          if (notFree.success && repeated) throw new AgendaError("uncertain", "slot taken after an uncertain booking of the same slot");
          if (notFree.success) {
            // A resposta de ocupado é uma consulta destes horários: a marcação de um deles, na mesma ligação, se apoia nela.
            const alternatives = notFree.data.horarios.map((slot) => ({ startsAt: slot.inicio, endsAt: slot.fim }));
            rememberSlots(request.callId, service.slug, alternatives, notFree.data.fuso_suposto || notFree.data.agenda_externa_nunca_lida);
            return { booked: false, timezone: notFree.data.fuso_da_regra, alternatives };
          }
          throw refusalOf("crm_find_and_book_appointment", payload, true);
        },
      );
    },

    async reschedule(request: RescheduleRequest): Promise<AgendaAppointment> {
      const deadline = startOperation();
      try {
        return await write(
          deadline,
          "crm_reschedule_appointment",
          `${request.callId}|${request.appointmentId}`,
          String(new Date(request.startsAt).getTime()),
          { appointment_id: request.appointmentId, new_starts_at: request.startsAt },
          (payload) => {
            const parsed = rescheduledShape.safeParse(payload);
            if (!parsed.success) throw refusalOf("crm_reschedule_appointment", payload, true);
            const appointment = parsed.data.compromisso;
            const startsAt = "starts_at" in appointment && typeof appointment.starts_at === "string" ? appointment.starts_at : request.startsAt;
            // Sem a situação do compromisso (`inalterado`), não se sabe se a equipe já o confirmou.
            return { id: appointment.id, startsAt, awaitingConfirmation: appointment.status !== "confirmed" || !rescheduleChecked(request) };
          },
        );
      } catch (error) {
        if (!(error instanceof AgendaError) || error.kind !== "uncertain") throw error;
        const confirmed = await rescheduledTo(deadline, request.appointmentId, request.startsAt);
        if (confirmed === null) throw error;
        uncertainWrites.delete(`crm_reschedule_appointment|${request.callId}|${request.appointmentId}`);
        return { ...confirmed, awaitingConfirmation: confirmed.awaitingConfirmation || !rescheduleChecked(request) };
      }
    },

    async upcoming(request: UpcomingRequest): Promise<AgendaUpcoming> {
      const deadline = startOperation();
      return guard(false, async () => {
        // Número que a agenda não conhece: não tem compromisso. Uma leitura nunca cria contato.
        const contactId = await existingContactOf(deadline, request.callerE164);
        if (contactId === null) return { appointments: [], hasMore: false };
        const now = deps.clock.now().getTime();
        const payload = await call(deadline, "crm_list_appointments", {
          contact_id: contactId,
          de: new Date(now).toISOString(),
          ate: new Date(now + UPCOMING_DAYS * DAY_MS).toISOString(),
          limite: MAX_UPCOMING,
        });
        const parsed = upcomingShape.safeParse(payload);
        // A recusa do CRM vem como lista vazia com `motivo`: não é "não tem compromisso".
        if (!parsed.success || refusalShape.safeParse(payload).success) throw refusalOf("crm_list_appointments", payload, false);
        for (const { id, tipo } of parsed.data.compromissos) if (tipo) rememberService(id, tipo.slug);
        const appointments = parsed.data.compromissos
          .filter((appointment) => STILL_ON.has(appointment.situacao))
          .map((appointment) => ({
            id: appointment.id,
            startsAt: appointment.inicio,
            endsAt: appointment.fim,
            timezone: appointment.fuso,
            awaitingConfirmation: appointment.situacao === "pending",
          }));
        return { appointments, hasMore: parsed.data.proximo !== null && parsed.data.proximo !== undefined };
      });
    },
  };
}

/**
 * Todo erro sai como `AgendaError`. Antes da escrita, é `unavailable`. Depois que o pedido de escrita
 * saiu, só a recusa HTTP 4xx (o CRM não chegou a executar) continua `unavailable`; o resto é `uncertain`.
 */
async function guard<T>(writing: boolean, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AgendaError) throw error;
    const name = error instanceof Error ? error.name : "unknown";
    if (writing && !(error instanceof McpHttpError && error.status >= 400 && error.status < 500)) {
      throw new AgendaError("uncertain", `write did not finish: ${name}`);
    }
    throw new AgendaError("unavailable", error instanceof McpHttpError ? `HTTP ${error.status}` : `request failed: ${name}`);
  }
}

/**
 * O período de um pedido de horários, e até que instante a resposta o cobre por inteiro. Começando já, são
 * os dias a partir de agora. Mais adiante, é o dia civil do começo e os dias seguintes, para não pedir o que
 * vem antes. O CRM aplica o fuso da agenda, que aqui não se sabe: o dia é o de 12 horas antes, que em nenhum
 * fuso passa do começo, e a cobertura conta até onde o último dia vai no fuso mais a leste.
 */
function periodOf(now: number, start: number, end: number, maxDays: number): { period: { dia?: string; dias_a_frente: number }; until: number } {
  if (start - now < 12 * HOUR_MS) {
    const days = Math.min(maxDays, Math.max(1, Math.ceil((end - now) / DAY_MS)));
    return { period: { dias_a_frente: days }, until: now + days * DAY_MS };
  }
  const dia = new Date(start - 12 * HOUR_MS).toISOString().slice(0, 10);
  const covered = new Date(`${dia}T00:00:00.000Z`).getTime() + 14 * HOUR_MS;
  // O CRM recusa mais de 62 dias, contadas as bordas que ele abre dos dois lados: 60 cabe em qualquer fuso.
  const days = Math.min(maxDays, 60, Math.max(1, Math.ceil((end - covered) / DAY_MS)));
  return { period: { dia, dias_a_frente: days }, until: covered + days * DAY_MS };
}
