import { z } from "zod";
import type { AgendaReceipt } from "./agenda";

/**
 * O pedaço do DeskLabs Protocol 0.1 que o DeskVoice fala como quem pede uma ação por MCP: o contexto que
 * vai em `params._meta`, o recibo que volta em `result._meta` e a consulta do recibo pela chave
 * (decisão [`0025`](../../../../docs/decisions/0025-protocolo-com-o-deskcomm.md)). Tudo o que vem do
 * outro lado é conferido aqui, e só os campos escritos aqui seguem adiante.
 */
const PROTOCOL_VERSION = "0.1.0";
const CONTEXT_KEY = "desklabs.protocol/context";
const RECEIPT_KEY = "desklabs.protocol/receipt";
export const GET_RECEIPT_TOOL = "desklabs_get_receipt";

/**
 * O contexto de uma ação pedida durante a ligação. A correlação é o id da ligação, e `hop` é 0: a causa
 * nasce aqui. Vai em `_meta` porque um CRM anterior ao protocolo o ignora, e recusaria um argumento novo.
 */
export function callContextMeta(context: { idempotencyKey: string; callId: string; agentId: string; installationId: string }): Record<string, unknown> {
  return {
    [CONTEXT_KEY]: {
      protocol_version: PROTOCOL_VERSION,
      idempotency_key: context.idempotencyKey,
      correlation_id: context.callId,
      hop: 0,
      actor: { product: "deskvoice", installation_id: context.installationId, agent: context.agentId },
    },
  };
}

const receiptShape = z.object({
  // Em 0.y, versão menor diferente é incompatível.
  protocol_version: z.string().regex(/^0\.1(\.\d+)?$/),
  receipt_id: z.uuid(),
  idempotency_key: z.string(),
  state: z.enum(["submitted", "working", "input_required", "completed", "failed", "canceled", "rejected"]),
  outcome: z.enum(["applied", "not_applied", "unknown"]),
  deduplicated: z.boolean(),
  occurred_at: z.iso.datetime({ offset: true }),
  resource: z.object({ type: z.string(), id: z.string() }).nullish(),
});

export const receiptLookupShape = z.object({ found: z.boolean(), receipt: z.unknown().optional(), absence_is_proof: z.boolean().optional() });

/** O recibo de `key`, ou `undefined` se não é um recibo que se entende ou é de outra operação. */
export function parseReceipt(value: unknown, key: string): { receipt: AgendaReceipt; appointmentId?: string } | undefined {
  const parsed = receiptShape.safeParse(value);
  if (!parsed.success || parsed.data.idempotency_key !== key) return undefined;
  const { receipt_id, state, outcome, deduplicated, occurred_at, resource } = parsed.data;
  const appointmentId = resource?.type === "appointment" ? z.uuid().safeParse(resource.id).data : undefined;
  return { receipt: { id: receipt_id, state, outcome, deduplicated, occurredAt: occurred_at }, ...(appointmentId !== undefined && { appointmentId }) };
}

export const receiptInMeta = (meta: Record<string, unknown> | undefined, key: string) => parseReceipt(meta?.[RECEIPT_KEY], key);

/** O que o recibo prova. `not_applied` só vale de um trabalho que terminou: o que ainda corre pode aplicar. */
export function provenOutcome(receipt: AgendaReceipt | undefined): "applied" | "not_applied" | undefined {
  if (receipt?.outcome === "applied") return "applied";
  if (receipt?.outcome === "not_applied" && ["completed", "failed", "canceled", "rejected"].includes(receipt.state)) return "not_applied";
  return undefined;
}
