import { encryptSecret, installationIdOf, noteAgendaWriteOutcome, openAgendaWrite, WHATSAPP_CONNECTOR_KEY, type Clock, type OrgQuery } from "@deskvoice/core";
import { callTool, McpProtocolError, type McpNet } from "../mcp/client";
import { readSetting } from "../settings";
import type { AgendaClient } from "./agenda";
import { createDeskcommAgendaClient } from "./deskcomm-agenda";
import { errorCodeInMeta, GET_RECEIPT_TOOL, parseReceipt, provenOutcome, receiptLookupShape } from "./desklabs-protocol";
import { loadWhatsAppConnector } from "./whatsapp";

// A rota de Saúde separa o token que não abre de outras falhas ao carregar a agenda.
export { ConnectorTokenUnreadableError } from "./whatsapp";

/**
 * A agenda de uma organização, resolvida pela configuração dela (fatia 1b da #330, regra 1 da resposta
 * de desenho de 24/11/2026; decisão [`0022`](../../../../docs/decisions/0022-conector-com-o-deskcomm-pelo-mcp.md)).
 *
 * Quem liga a agenda é o conector `deskcomm` com o endereço do CRM (`crmUrl`), o mesmo que a tela do
 * conector grava desde o #601: o endereço e o token já estão lá, e o token não ganha cópia. Sem
 * `crmUrl`, ou com outro conector, a organização não tem agenda, e nada muda para ela.
 *
 * O cliente é da organização, e não do processo: a sessão o resolve pelo `OrgQuery` da ligação, e o
 * de uma organização nunca atende a ligação de outra.
 */

/**
 * A organização de `q` tem a agenda do CRM ligada? Lê o que está gravado, sem abrir o token: serve à
 * tela, que só precisa saber se as ferramentas de agenda podem ser marcadas.
 */
export async function hasOrgAgenda(q: OrgQuery): Promise<boolean> {
  const value = await readSetting(q, WHATSAPP_CONNECTOR_KEY);
  if (typeof value !== "object" || value === null) return false;
  const stored = value as { type?: unknown; crmUrl?: unknown };
  return stored.type === "deskcomm" && typeof stored.crmUrl === "string" && stored.crmUrl !== "";
}

export interface OrgAgendaDeps {
  clock: Clock;
  /** A rede do cliente; em teste, falsa. Padrão: a de verdade, pelo `safeFetch`. */
  net?: McpNet;
}

/**
 * O cliente da agenda da organização de `q`, ou `null` se ela não ligou a agenda. Configuração
 * malformada ou token que não abre é erro: quem chama decide (a sessão registra e segue sem agenda).
 */
export async function loadOrgAgenda(q: OrgQuery, secretKey: Buffer, deps: OrgAgendaDeps): Promise<AgendaClient | null> {
  const connector = await loadWhatsAppConnector(q, secretKey);
  if (connector === null || connector.type !== "deskcomm" || !connector.crmUrl) return null;
  return createDeskcommAgendaClient(
    { baseUrl: connector.crmUrl, token: connector.token, installationId: installationIdOf(secretKey), ...(connector.channelSessionId !== undefined && { channelSessionId: connector.channelSessionId }) },
    {
      clock: deps.clock,
      journal: {
        open: ({ args, ...write }) => openAgendaWrite(q, { ...write, requestEnc: encryptSecret(JSON.stringify(args), secretKey) }, deps.clock.now()),
        settled: (idempotencyKey, outcome) => noteAgendaWriteOutcome(q, idempotencyKey, outcome),
      },
      ...(deps.net !== undefined && { net: deps.net }),
    },
  );
}

/** O que uma consulta de recibo diz. `unproven`: nada; vale perguntar de novo. `no_protocol`: este CRM não tem a consulta. */
export type AgendaReceiptAnswer = { outcome: "applied" | "not_applied"; appointmentId?: string } | "unproven" | "no_protocol";

/** O código do MCP para a ferramenta que não existe, no erro JSON-RPC ou no texto de `isError`, como o CRM anterior ao protocolo responde. */
const NO_SUCH_TOOL = /-3260[12]\b/;
const RECEIPT_TIMEOUT_SECONDS = 10;

/**
 * A consulta do recibo fora da ligação, para a rotina que retoma a escrita sem desfecho. Só lê: aqui não há
 * como marcar nem remarcar. `origin` é o CRM do conector de agora, que pode não ser o que recebeu o pedido.
 * `null`: a organização não tem mais a agenda do CRM.
 *
 * A ausência do recibo nunca é prova aqui, mesmo que o CRM a declare: do pedido que ficou sem resposta não se
 * sabe se chegou.
 */
export async function loadOrgAgendaReceipts(
  q: OrgQuery,
  secretKey: Buffer,
  net?: McpNet,
): Promise<{ origin: string; lookup(idempotencyKey: string): Promise<AgendaReceiptAnswer> } | null> {
  const connector = await loadWhatsAppConnector(q, secretKey);
  if (connector === null || connector.type !== "deskcomm" || !connector.crmUrl) return null;
  const { origin } = new URL(connector.crmUrl);
  const server = { slug: "deskcomm", url: new URL("/api/mcp", origin).toString(), headerName: "Authorization", secret: `Bearer ${connector.token}`, timeoutSeconds: RECEIPT_TIMEOUT_SECONDS };
  return {
    origin,
    async lookup(idempotencyKey) {
      try {
        const result = await callTool(server, GET_RECEIPT_TOOL, { idempotency_key: idempotencyKey }, net);
        if (result.isError) return errorCodeInMeta(result.meta) === undefined && NO_SUCH_TOOL.test(result.text) ? "no_protocol" : "unproven";
        const lookup = receiptLookupShape.safeParse(JSON.parse(result.text));
        if (!lookup.success || !lookup.data.found) return "unproven";
        const found = parseReceipt(lookup.data.receipt, idempotencyKey);
        const outcome = provenOutcome(found?.receipt);
        return outcome === undefined ? "unproven" : { outcome, ...(found?.appointmentId !== undefined && { appointmentId: found.appointmentId }) };
      } catch (error) {
        // Fora do ar, credencial recusada, resposta quebrada: nenhuma diz o que aconteceu com a escrita.
        return error instanceof McpProtocolError && NO_SUCH_TOOL.test(error.message) ? "no_protocol" : "unproven";
      }
    },
  };
}
