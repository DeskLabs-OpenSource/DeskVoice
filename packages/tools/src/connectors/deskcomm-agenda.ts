import { randomUUID } from "node:crypto";
import { type AgendaWriteOutcome, type AgendaWriteTool, type Clock, toE164 } from "@deskvoice/core";
import { z } from "zod";
import { callTool, McpHttpError, McpResponseTooLargeError, type McpEndpoint, type McpNet } from "../mcp/client";
import { safeFetch, SafeFetchTimeoutError } from "../net/safe-fetch";
import {
  AgendaError,
  type AgendaAppointment,
  type AgendaClient,
  type AgendaFailure,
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
  type AgendaWriteTrace,
} from "./agenda";
import { callContextMeta, errorCodeInMeta, GET_MANIFEST_TOOL, GET_RECEIPT_TOOL, manifestShape, parseReceipt, provenOutcome, receiptInMeta, receiptLookupShape, refusedInMeta } from "./desklabs-protocol";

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

/**
 * Onde fica o CRM e com que token. O token é `dsk_…`, com `mcp:read` e `mcp:write` e o papel `ai_operator`,
 * o menor que marca e remarca: com `agent`, só as leituras passam.
 */
export interface DeskcommAgendaConfig {
  /** O endereço do CRM, sem caminho: `https://crm.exemplo.com`. */
  baseUrl: string;
  token: string;
  /** Que instalação do DeskVoice está pedindo (`installationIdOf`). Vai no contexto do protocolo. */
  installationId: string;
  /** O canal por onde o CRM cria a conversa de um contato novo. Ausente: a regra do CRM escolhe. */
  channelSessionId?: string;
  /**
   * O prazo de cada operação (`freeSlots`, `book`, `reschedule`), somados todos os pedidos dela ao CRM.
   * Ausente: `DESKCOMM_AGENDA_OPERATION_TIMEOUT_SECONDS`.
   */
  timeoutSeconds?: number;
}

/**
 * Onde a escrita fica gravada fora deste processo, para outro perguntar por ela se este morrer
 * (`agenda_writes`). `open` vem antes do envio, e se falhar nada sai.
 */
export interface AgendaWriteJournal {
  open(write: { idempotencyKey: string; callId: string; agentId: string; tool: AgendaWriteTool; crmOrigin: string; args: Record<string, unknown> }): Promise<void>;
  settled(idempotencyKey: string, outcome: AgendaWriteOutcome): Promise<void>;
}

export interface DeskcommAgendaDeps {
  clock: Clock;
  journal: AgendaWriteJournal;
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

/**
 * O prazo da consulta do recibo, quando a resposta de uma escrita se perde. A consulta é uma sessão MCP só
 * (três pedidos) e uma leitura por chave. Dos 10 s da operação, uma marcação usa de três a seis sessões, o
 * que dá de 1,7 a 3,3 s para cada: 2 s é a parte de uma sessão. Como o prazo da operação, é proposta a
 * confirmar com a latência medida do `/api/mcp`.
 *
 * É também o que a escrita deixa guardado, no máximo a metade do que resta, mas só com um CRM que já
 * mostrou falar o protocolo (`speaksProtocol`): com os outros, cortar a escrita antes só criaria incerteza.
 */
const RECEIPT_LOOKUP_MS = 2000;

/**
 * Os CRMs que já responderam no protocolo desde que o processo subiu. O cliente nasce a cada ligação, e por
 * isso a lembrança é do processo. Só decide quanto a escrita espera e se a repetição pergunta antes ao
 * manifesto, nunca o desfecho dela.
 * ponytail: não esquece o CRM que voltou de versão; lá a escrita espera menos até o processo reiniciar.
 */
const speaksProtocol = new Set<string>();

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

/** Uma escrita, com o que a repetição dela precisa levar igual. */
interface UncertainWrite {
  identity: string;
  key: string;
  args: Record<string, unknown>;
  meta: Record<string, unknown>;
  /** Alguma tentativa ficou sem resposta: ela ainda pode estar a caminho do CRM. */
  unanswered?: boolean;
}

/** Uma tentativa de escrita: a operação, o rastro e se o CRM a recusou com um erro que diz que nada foi gravado. */
interface WriteAttempt {
  operation: UncertainWrite;
  trace: AgendaWriteTrace;
  refused?: boolean;
  /** A repetição não saiu: o CRM declara que não honra a chave. */
  unsent?: boolean;
}

/**
 * Recusas em que a escrita pode ter acontecido: a mesma chave ainda corre, já foi usada (cada operação tem a
 * sua, então quem a usou foi uma entrega anterior deste pedido), ou outro sistema não confirmou.
 */
const UNCERTAIN = new Set(["idempotency_in_progress", "idempotency_conflict", "agenda_amigo_unconfirmed"]);

/** O código de erro do protocolo que tem motivo técnico para o operador. Os outros são recusa de negócio. */
const FAILURE_BY_CODE = new Map<string, AgendaFailure>([
  ["unauthenticated", "unauthorized"],
  ["forbidden", "unauthorized"],
  ["rate_limited", "rate_limited"],
]);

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
  const uncertainWrites = new Map<string, UncertainWrite>();
  /** O relógio de uma operação: o instante em que ela acaba, pelo `Clock`. */
  const startOperation = (): number => deps.clock.now().getTime() + operationMs;
  /**
   * O que sobra do prazo da operação, em milissegundos: é o prazo do pedido seguinte. Acabou: o pedido
   * não sai, e a operação é `unavailable` (nada foi enviado por ele).
   */
  const remainingMs = (deadline: number, name: string): number => {
    const remaining = deadline - deps.clock.now().getTime();
    if (remaining <= 0) throw new AgendaError("unavailable", `operation deadline passed before ${name}`, "other", undefined, "timeout");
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
   * `unavailable` numa leitura e `uncertain` numa escrita: o CRM pode ter gravado antes de falhar. Na
   * escrita (`writing`), o que a resposta traz de rastro entra em `trace` antes de qualquer conferência.
   */
  async function call(deadline: number, name: string, args: Record<string, unknown>, writing?: WriteAttempt): Promise<unknown> {
    const server = { ...endpoint, timeoutSeconds: remainingMs(deadline, name) / 1000 };
    const result = await (writing === undefined ? callTool(server, name, args, net) : callWriting(server, name, args, writing));
    const failed = writing !== undefined ? "uncertain" : "unavailable";
    if (result.isError) throw new AgendaError(failed, `${name} answered isError`, "other", undefined, FAILURE_BY_CODE.get(errorCodeInMeta(result.meta) ?? ""));
    try {
      return JSON.parse(result.text) as unknown;
    } catch {
      throw new AgendaError(failed, `${name} answered something that is not JSON`);
    }
  }

  async function callWriting(server: McpEndpoint, name: string, args: Record<string, unknown>, attempt: WriteAttempt) {
    const { operation, trace } = attempt;
    try {
      const result = await callTool(server, name, args, net, { "Idempotency-Key": operation.key }, operation.meta);
      trace.requestId = result.requestId;
      noteReceipt(trace, receiptInMeta(result.meta, operation.key));
      attempt.refused = result.isError && refusedInMeta(result.meta);
      if (attempt.refused) speaksProtocol.add(endpoint.url);
      return result;
    } catch (error) {
      if (error instanceof McpHttpError) trace.requestId = error.requestId;
      throw error;
    }
  }

  function noteReceipt(trace: AgendaWriteTrace, found: ReturnType<typeof parseReceipt>): void {
    if (found === undefined) return;
    speaksProtocol.add(endpoint.url);
    trace.receipt = found.receipt;
    if (found.appointmentId !== undefined) trace.appointmentId = found.appointmentId;
  }

  /**
   * O que aconteceu com uma escrita incerta, perguntado ao CRM pela chave. `null`: ninguém provou nada, e
   * quem chama segue como se não houvesse protocolo. CRM antigo, sem a ferramenta, cai aqui.
   *
   * A ausência do recibo só prova que nada foi gravado se o CRM o declara E já tinha respondido a toda
   * tentativa da escrita: a que ficou sem resposta pode ainda estar a caminho, e gravar depois da consulta.
   * Pelo mesmo motivo, com uma tentativa sem resposta, o `not_applied` que veio na recusa de outra não
   * basta: ele fala da que foi recusada. O que a consulta acha é da chave, e vale para todas.
   */
  async function settle(deadline: number, operation: UncertainWrite, trace: AgendaWriteTrace): Promise<"applied" | "not_applied" | "absent" | null> {
    const answered = provenOutcome(trace.receipt);
    if (answered === "applied" || (answered === "not_applied" && operation.unanswered !== true)) return answered;
    try {
      const lookupDeadline = Math.min(deadline, deps.clock.now().getTime() + RECEIPT_LOOKUP_MS);
      const lookup = receiptLookupShape.safeParse(await call(lookupDeadline, GET_RECEIPT_TOOL, { idempotency_key: trace.idempotencyKey }));
      if (!lookup.success) return null;
      speaksProtocol.add(endpoint.url);
      if (!lookup.data.found) return lookup.data.absence_is_proof === true && operation.unanswered !== true ? "absent" : null;
      const found = parseReceipt(lookup.data.receipt, trace.idempotencyKey);
      noteReceipt(trace, found);
      return provenOutcome(found?.receipt) ?? null;
    } catch {
      // A consulta é o melhor esforço: quem chama já tem o erro da escrita, e é ele que vale.
      return null;
    }
  }

  /**
   * O desfecho que a ligação soube, no que ficou gravado. Se a gravação falha, a operação continua em aberto
   * lá: a rotina pergunta ao CRM e chega ao mesmo desfecho. O que o CRM respondeu não muda por causa disso.
   */
  const settledAs = (key: string, outcome: AgendaWriteOutcome): Promise<void> => deps.journal.settled(key, outcome).catch(() => undefined);

  /**
   * O CRM que fala o protocolo honra a chave de `tool`? Quem diz é o manifesto dele. Sem manifesto que se
   * leia, vale o que se sabe das versões: a marcação já honrava a chave na 1.127.0, e a remarcação, desde a
   * 1.128.0; antes dela, mover para o horário em que o compromisso já está não muda nada.
   */
  async function honorsKey(deadline: number, tool: string): Promise<boolean> {
    if (!speaksProtocol.has(endpoint.url)) return true;
    try {
      const manifest = manifestShape.safeParse(await call(Math.min(deadline, deps.clock.now().getTime() + RECEIPT_LOOKUP_MS), GET_MANIFEST_TOOL, {}));
      return !manifest.success || manifest.data.capabilities.some((capability) => capability.tool === tool && capability.idempotency?.honored === true);
    } catch {
      // A pergunta é o melhor esforço: sem resposta, segue o que se sabe das versões.
      return true;
    }
  }

  /**
   * Uma escrita, com a identidade dela. `target` é o que a operação muda, dentro da ligação; `identity`
   * é o pedido, sem depender de como o instante foi escrito.
   *
   * A chave vai no cabeçalho e no contexto do protocolo, nunca como argumento. Um CRM anterior à 1.128.0
   * a aceita e a ignora na remarcação: lá a repetição não tem proteção do servidor, e por isso o cliente
   * nunca repete por conta própria. Resultado incerto é resolvido por consulta (`settle`): `applied`
   * monta o resultado com o compromisso do recibo, e `null` diz que o recibo não basta.
   *
   * Todo envio é gravado antes de sair (`journal`), a repetição também. Sem a gravação o pedido não sai.
   */
  async function write<T extends object>(
    deadline: number,
    name: AgendaWriteTool,
    target: string,
    identity: string,
    request: { callId: string; agentId: string },
    args: Record<string, unknown>,
    read: (payload: unknown, inDoubt: () => boolean, trace: AgendaWriteTrace) => T,
    applied: (appointmentId: string | undefined, trace: AgendaWriteTrace) => T | null,
  ): Promise<T & { trace: AgendaWriteTrace }> {
    const slot = `${name}|${target}`;
    const pending = uncertainWrites.get(slot);
    const repeated = pending?.identity === identity;
    let operation: UncertainWrite;
    if (repeated) operation = pending;
    else {
      const key = newKey();
      operation = { identity, key, args, meta: callContextMeta({ idempotencyKey: key, callId: request.callId, agentId: request.agentId, installationId: config.installationId }) };
    }
    const trace: AgendaWriteTrace = { idempotencyKey: operation.key };
    const attempt: WriteAttempt = { operation, trace };
    /**
     * Uma recusa desta tentativa deixa em aberto se a operação gravou? Sim, se uma anterior ficou sem
     * resposta (o CRM a recusou antes de ver a outra gravar), ou se há uma anterior, ou um recibo, e o
     * recibo não prova que esta chave nada gravou.
     */
    const inDoubt = (): boolean => operation.unanswered === true || ((repeated || trace.receipt !== undefined) && provenOutcome(trace.receipt) !== "not_applied");
    const reserved = speaksProtocol.has(endpoint.url) ? Math.min(RECEIPT_LOOKUP_MS, (deadline - deps.clock.now().getTime()) / 2) : 0;
    try {
      if (repeated && !(await honorsKey(deadline, name))) {
        attempt.unsent = true;
        throw new AgendaError("uncertain", `${name} was not sent again: the CRM does not honor the idempotency key`);
      }
      try {
        await deps.journal.open({ idempotencyKey: operation.key, callId: request.callId, agentId: request.agentId, tool: name, crmOrigin: base.origin, args: operation.args });
      } catch (error) {
        throw new AgendaError("unavailable", `the write was not recorded, so it was not sent: ${error instanceof Error ? error.name : "unknown"}`);
      }
      const result = await guard(true, async () => read(await call(deadline - reserved, name, operation.args, attempt), inDoubt, trace));
      // O corpo diz que gravou e o recibo não o confirma: vale o recibo, e quem resolve é a consulta.
      const wrote = !("booked" in result && result.booked === false);
      if (wrote && trace.receipt !== undefined && trace.receipt.outcome !== "applied") throw new AgendaError("uncertain", `${name} answered success with a receipt that says ${trace.receipt.outcome}`);
      uncertainWrites.delete(slot);
      // A marcação que achou o horário ocupado responde sem erro, e nada gravou.
      await settledAs(operation.key, wrote ? "applied" : "not_applied");
      return { ...result, trace };
    } catch (error) {
      if (!(error instanceof AgendaError)) throw error;
      const doubtful = error.kind === "refused" && inDoubt();
      // `unavailable` diz que esta tentativa não gravou. A anterior, incerta, continua incerta.
      const stillUncertain = error.kind === "unavailable" && repeated;
      if (error.kind !== "uncertain" && !doubtful && !stillUncertain) {
        await settledAs(operation.key, "not_applied");
        throw new AgendaError(error.kind, error.message, error.refusal, trace, error.failure);
      }
      if (attempt.refused === true && operation.unanswered !== true) {
        uncertainWrites.delete(slot);
        await settledAs(operation.key, "not_applied");
        throw new AgendaError("refused", `${name} was refused before it was applied`, "other", trace, error.failure);
      }
      if (attempt.unsent !== true && trace.requestId === undefined && trace.receipt === undefined) operation.unanswered = true;
      const settled = await settle(deadline, operation, trace);
      const result = settled === "applied" ? applied(trace.appointmentId, trace) : null;
      if (result !== null) {
        uncertainWrites.delete(slot);
        await settledAs(operation.key, "applied");
        return { ...result, trace: { ...trace, settledBy: "receipt" } };
      }
      if (settled === "not_applied") {
        uncertainWrites.delete(slot);
        await settledAs(operation.key, "not_applied");
        throw new AgendaError("refused", `${name} was not applied, says the receipt`, "other", { ...trace, settledBy: "receipt" }, error.failure);
      }
      // Sem recibo, a repetição é a mesma operação e leva a mesma chave.
      uncertainWrites.delete(slot);
      uncertainWrites.set(slot, operation);
      if (uncertainWrites.size > 500) uncertainWrites.delete(uncertainWrites.keys().next().value as string);
      if (settled === "absent") {
        await settledAs(operation.key, "not_applied");
        throw new AgendaError("refused", `${name} left no receipt, and the CRM says that proves it did not happen`, "other", { ...trace, settledBy: "absence" }, error.failure);
      }
      throw new AgendaError("uncertain", error.message, error.refusal, trace, error.failure);
    }
  }

  /**
   * As leituras que vêm antes de uma marcação. A falha delas diz que esta tentativa não gravou; se a mesma
   * marcação já está incerta nesta ligação, ela continua incerta. Sem as leituras não há contato nem tipo
   * para comparar, e a operação é reconhecida pela ferramenta, pela ligação e pelo horário (`when`).
   */
  async function beforeBooking(deadline: number, name: string, when: string, request: { serviceType: string; callerE164: string; callId: string }) {
    try {
      return await guard(false, async () => ({ service: await serviceOf(deadline, request.serviceType), contactId: await contactOf(deadline, request.callerE164) }));
    } catch (error) {
      const pending = [...uncertainWrites].find(([slot, operation]) => slot.startsWith(`${name}|${request.callId}|`) && operation.identity.endsWith(`|${when}`))?.[1];
      if (!(error instanceof AgendaError) || pending === undefined) throw error;
      throw new AgendaError("uncertain", error.message, error.refusal, { idempotencyKey: pending.key }, error.failure);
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
    if (!response.ok) throw new AgendaError("unavailable", `open-with-contact answered HTTP ${response.status}`, "other", undefined, failureOfStatus(response.status));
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
      const when = String(new Date(request.startsAt).getTime());
      const { service, contactId } = await beforeBooking(deadline, "crm_book_appointment", when, request);
      // Daqui em diante o pedido de escrita sai: falha que não é recusa é resultado incerto.
      return write(
        deadline,
        "crm_book_appointment",
        `${request.callId}|${contactId}`,
        `${service.slug}|${when}`,
        request,
        { event_type_slug: service.slug, starts_at: request.startsAt, contact_id: contactId },
        (payload, _inDoubt, trace) => {
          const parsed = bookedShape.safeParse(payload);
          if (!parsed.success) throw refusalOf("crm_book_appointment", payload, true);
          trace.appointmentId = parsed.data.compromisso.id;
          rememberService(parsed.data.compromisso.id, service.slug);
          return {
            id: parsed.data.compromisso.id,
            startsAt: parsed.data.compromisso.starts_at,
            awaitingConfirmation: parsed.data.aguarda_confirmacao || !checkedSlots.has(slotKey(request.callId, service.slug, request.startsAt)),
          };
        },
        (id, { receipt }) => {
          if (id === undefined) return null;
          rememberService(id, service.slug);
          return { id, startsAt: request.startsAt, awaitingConfirmation: service.needsConfirmation || receipt?.awaitingApproval === true || !checkedSlots.has(slotKey(request.callId, service.slug, request.startsAt)) };
        },
      );
    },

    async bookAt(request: BookAtRequest): Promise<BookAtResult> {
      const deadline = startOperation();
      // "9:00" e "09:00" são o mesmo pedido: a repetição precisa achar a chave da primeira.
      const when = `${request.day}|${request.time.padStart(5, "0")}`;
      const { service, contactId } = await beforeBooking(deadline, "crm_find_and_book_appointment", when, request);
      // A consulta e a marcação são uma chamada só do lado do CRM: daqui em diante é escrita.
      return write<BookAtResult>(
        deadline,
        "crm_find_and_book_appointment",
        `${request.callId}|${contactId}`,
        `${service.slug}|${when}`,
        request,
        { event_type_slug: service.slug, dia: request.day, horario: request.time, contact_id: contactId },
        (payload, inDoubt, trace) => {
          const booked = bookedAtShape.safeParse(payload);
          if (booked.success) {
            trace.appointmentId = booked.data.compromisso.id;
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
          if (notFree.success && inDoubt()) throw new AgendaError("uncertain", "slot taken after an uncertain booking of the same slot");
          if (notFree.success) {
            // A resposta de ocupado é uma consulta destes horários: a marcação de um deles, na mesma ligação, se apoia nela.
            const alternatives = notFree.data.horarios.map((slot) => ({ startsAt: slot.inicio, endsAt: slot.fim }));
            rememberSlots(request.callId, service.slug, alternatives, notFree.data.fuso_suposto || notFree.data.agenda_externa_nunca_lida);
            return { booked: false, timezone: notFree.data.fuso_da_regra, alternatives };
          }
          throw refusalOf("crm_find_and_book_appointment", payload, true);
        },
        // O recibo não traz o instante nem o aviso de agenda externa nunca lida: o horário é o local que a pessoa
        // disse, sem fuso, e a equipe confirma, ainda que a ligação tenha consultado outros horários (0025, item 9).
        (id) => {
          if (id === undefined) return null;
          rememberService(id, service.slug);
          return { booked: true, appointment: { id, startsAt: `${request.day}T${request.time.padStart(5, "0")}:00`, awaitingConfirmation: true } };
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
          request,
          { appointment_id: request.appointmentId, new_starts_at: request.startsAt },
          (payload, _inDoubt, trace) => {
            const parsed = rescheduledShape.safeParse(payload);
            if (!parsed.success) throw refusalOf("crm_reschedule_appointment", payload, true);
            const appointment = parsed.data.compromisso;
            trace.appointmentId = appointment.id;
            const startsAt = "starts_at" in appointment && typeof appointment.starts_at === "string" ? appointment.starts_at : request.startsAt;
            // Sem a situação do compromisso (`inalterado`), não se sabe se a equipe já o confirmou.
            return { id: appointment.id, startsAt, awaitingConfirmation: appointment.status !== "confirmed" || !rescheduleChecked(request) };
          },
          // Remarcar mantém a situação do compromisso, e o recibo não a diz: a equipe confirma (0025, item 9).
          (id) => (id !== undefined && id !== request.appointmentId ? null : { id: request.appointmentId, startsAt: request.startsAt, awaitingConfirmation: true }),
        );
      } catch (error) {
        if (!(error instanceof AgendaError) || error.kind !== "uncertain") throw error;
        const confirmed = await rescheduledTo(deadline, request.appointmentId, request.startsAt);
        if (confirmed === null) throw error;
        uncertainWrites.delete(`crm_reschedule_appointment|${request.callId}|${request.appointmentId}`);
        if (error.trace !== undefined) await settledAs(error.trace.idempotencyKey, "applied");
        return {
          ...confirmed,
          awaitingConfirmation: confirmed.awaitingConfirmation || !rescheduleChecked(request),
          ...(error.trace !== undefined && { trace: { ...error.trace, appointmentId: confirmed.id, settledBy: "agenda" } }),
        };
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

function failureOfStatus(status: number): AgendaFailure | undefined {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 429) return "rate_limited";
  return status >= 500 ? "server_error" : undefined;
}

/** O motivo de um pedido que não trouxe resposta útil. A falha de conexão traz a causa (`fetch failed`) ou o código (DNS). */
function failureOf(error: unknown): AgendaFailure | undefined {
  if (error instanceof McpHttpError) return failureOfStatus(error.status);
  if (error instanceof SafeFetchTimeoutError) return "timeout";
  return error instanceof Error && (error.cause !== undefined || "code" in error) ? "network" : undefined;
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
      throw new AgendaError("uncertain", `write did not finish: ${name}`, "other", undefined, failureOf(error));
    }
    throw new AgendaError("unavailable", error instanceof McpHttpError ? `HTTP ${error.status}` : `request failed: ${name}`, "other", undefined, failureOf(error));
  }
}

/**
 * O período de um pedido de horários, e até que instante a resposta o cobre por inteiro. Começando já, são
 * os dias a partir de agora. Mais adiante, é o dia civil do começo e os dias seguintes, para não pedir o que
 * vem antes. O CRM aplica o fuso da agenda, que aqui não se sabe: o dia é o de 12 horas antes, que em nenhum
 * fuso passa do começo. A cobertura vai até 14 horas depois do último dia em UTC, que é até onde o CRM lê.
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
