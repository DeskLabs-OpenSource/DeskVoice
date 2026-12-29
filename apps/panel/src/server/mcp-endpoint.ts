import { findMcpServerToken, markMcpServerTokenUsed, recordOrgEvent, withOrg } from "@deskvoice/core";
import type { McpServerPrincipal } from "@deskvoice/core";
import type { OrgQuery } from "@deskvoice/core";
import type { ServerDeps } from "./context";

/**
 * O DeskVoice como SERVIDOR MCP — o sentido inverso do cliente de `packages/tools/src/mcp`.
 *
 * Primeira fatia: só leitura, três ferramentas, token por organização. O desenho está na issue #709 e
 * o que ele reaproveita é o que o cliente já usa: transporte JSON sobre HTTP, resultado tipado e
 * isolamento por organização na própria transação (`withOrg`), não em `where` escrito à mão.
 *
 * O token é a única coisa que chega sem sessão. Ele é procurado pelo hash com o papel de sistema
 * (não há como saber a organização antes de achar a linha) e, a partir daí, tudo roda preso à
 * organização dele — uma ferramenta que alguém esqueça de filtrar continua sem ver a de outro.
 */

/** Versão do protocolo que este servidor fala. O cliente do produto já entende esta forma. */
export const MCP_PROTOCOL_VERSION = "2025-06-18";

/** Teto de linhas por resposta de ferramenta. Não é paginação: é o que cabe sem estourar o turno. */
const LIMITE_PADRAO = 20;
const LIMITE_MAXIMO = 100;
/** Eventos de uma ligação: a linha do tempo inteira cabe com folga; o teto evita ligação patológica. */
const EVENTOS_POR_LIGACAO = 500;

export type McpPrincipal = McpServerPrincipal;

/** Recusa de ferramenta por argumento ruim: vira `-32602`, não `isError` (o pedido nem chegou a rodar). */
export class McpInvalidParams extends Error {}

interface JsonRpcError {
  code: number;
  message: string;
  data?: Record<string, string>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const rpcError = (id: unknown, code: number, message: string, data?: Record<string, string>) => ({
  jsonrpc: "2.0" as const,
  id: typeof id === "string" || typeof id === "number" ? id : null,
  error: { code, message, ...(data !== undefined && { data }) } satisfies JsonRpcError,
});

/**
 * Procura o token pelo hash. Devolve `null` para token ausente, inventado ou revogado — e a rota
 * responde a mesma coisa nos três casos, porque dizer qual deles foi entregaria a existência do token.
 */
export async function authenticateMcpToken(deps: ServerDeps, token: string): Promise<McpPrincipal | null> {
  return findMcpServerToken(deps.db, token);
}

/**
 * Marca o uso. Falhar aqui não derruba a chamada (o token vale; o carimbo é conveniência da tela),
 * mas a falha fica no log do painel.
 */
export async function touchMcpToken(deps: ServerDeps, principal: McpPrincipal): Promise<void> {
  try {
    await markMcpServerTokenUsed(deps.db, principal);
  } catch (error) {
    process.stderr.write(`[panel] could not mark the use of MCP server token ${principal.tokenId}: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

/**
 * O catálogo. `additionalProperties: false` em todas: o cliente do produto recusa esquema aberto ao
 * liberar ferramenta (`packages/tools/src/mcp/schema.ts`), então o nosso servidor fala a mesma língua.
 */
interface McpServerTool {
  name: string;
  /** O escopo que o token precisa ter. Obrigatório: ferramenta nova não nasce sem dizer o seu. */
  scope: "read" | "write";
  description: string;
  inputSchema: Record<string, unknown>;
}

/**
 * Cada ferramenta vale só para o token que tem o escopo dela, por igualdade: `write` não inclui `read`.
 * Os tokens já emitidos têm todos `read` (é o único que a tela cria e o padrão da coluna), e por isso
 * seguem com as três ferramentas de leitura. Nenhum deles alcança uma ferramenta `write` que venha a
 * existir: quem precisar dela cria um token novo.
 */
export const MCP_TOOLS: readonly McpServerTool[] = [
  {
    name: "listar_ligacoes",
    scope: "read",
    description:
      "Lista as ligações da organização no período, da mais recente para a mais antiga, com desfecho, duração, custo e o agente que atendeu.",
    inputSchema: {
      type: "object",
      properties: {
        desde: { type: "string", description: "Início do período, em ISO 8601 (ex.: 2026-12-01T00:00:00Z)." },
        ate: { type: "string", description: "Fim do período, em ISO 8601." },
        limite: { type: "integer", minimum: 1, maximum: LIMITE_MAXIMO, description: "Quantas ligações devolver (padrão 20)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "ler_ligacao",
    scope: "read",
    description:
      "Lê uma ligação pelo id: o registro completo e a linha do tempo dela (transcrição e eventos), na ordem em que aconteceram.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Id da ligação (UUID), como veio de listar_ligacoes." } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "listar_agentes",
    scope: "read",
    description: "Lista os agentes da organização com o que cada um usa: papel, idioma, teto de duração e ferramentas.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isoArgument(value: unknown, campo: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.trim() === "") throw new McpInvalidParams(`"${campo}" precisa ser data em ISO 8601.`);
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new McpInvalidParams(`"${campo}" não é uma data válida: ${JSON.stringify(value)}.`);
  return parsed.toISOString();
}

function limitArgument(value: unknown): number {
  if (value === undefined || value === null) return LIMITE_PADRAO;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw new McpInvalidParams(`"limite" precisa ser inteiro entre 1 e ${LIMITE_MAXIMO}.`);
  return Math.min(value, LIMITE_MAXIMO);
}

async function runTool(q: OrgQuery, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "listar_ligacoes") {
    const desde = isoArgument(args.desde, "desde");
    const ate = isoArgument(args.ate, "ate");
    const limite = limitArgument(args.limite);
    return q.many(
      `select c.id, c.direction, c.status, c.end_reason, c.from_e164, c.to_e164,
              c.started_at, c.answered_at, c.ended_at, c.cost_cents, c.summary,
              a.name as agent_name
         from calls c
         left join agents a on a.organization_id = c.organization_id and a.id = c.agent_id
        where ($1::timestamptz is null or c.started_at >= $1)
          and ($2::timestamptz is null or c.started_at <= $2)
        order by c.started_at desc
        limit $3`,
      [desde, ate, limite],
    );
  }
  if (name === "ler_ligacao") {
    const id = args.id;
    if (typeof id !== "string" || !UUID.test(id)) throw new McpInvalidParams(`"id" precisa ser o UUID de uma ligação.`);
    const call = await q.one(
      `select c.id, c.direction, c.status, c.end_reason, c.from_e164, c.to_e164,
              c.started_at, c.answered_at, c.ended_at, c.cost_cents, c.summary,
              a.name as agent_name
         from calls c
         left join agents a on a.organization_id = c.organization_id and a.id = c.agent_id
        where c.id = $1`,
      [id],
    );
    if (call === null) return { encontrada: false, ligacao: null, eventos: [] };
    const eventos = await q.many(
      `select at, kind, payload from call_events where call_id = $1 order by at, id limit $2`,
      [id, EVENTOS_POR_LIGACAO],
    );
    return { encontrada: true, ligacao: call, eventos };
  }
  if (name === "listar_agentes") {
    return q.many(
      `select id, name, role_label, enabled, language, tools, max_call_seconds
         from agents order by name`,
    );
  }
  throw new McpInvalidParams(`Ferramenta desconhecida: ${JSON.stringify(name)}.`);
}

export interface McpReply {
  status: number;
  body?: unknown;
}

/**
 * Um pedido JSON-RPC por requisição (é o que o Streamable HTTP do cliente do produto faz). Notificação
 * responde 202 sem corpo; o resto devolve o envelope.
 */
export async function handleMcpMessage(deps: ServerDeps, principal: McpPrincipal, raw: unknown): Promise<McpReply> {
  if (!isRecord(raw) || raw.jsonrpc !== "2.0" || typeof raw.method !== "string") {
    return { status: 200, body: rpcError(null, -32600, "Pedido inválido: espere JSON-RPC 2.0 com \"method\".") };
  }
  const id = raw.id;
  const method = raw.method;
  if (method.startsWith("notifications/")) return { status: 202 };
  if (method === "initialize") {
    return {
      status: 200,
      body: {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "deskvoice", version: deps.appVersion },
          instructions:
            "As ferramentas devolvem só os dados da organização dona do token. A fatia de escrita (iniciar ligação) ainda não existe.",
        },
      },
    };
  }
  if (method === "ping") return { status: 200, body: { jsonrpc: "2.0", id: id ?? null, result: {} } };
  if (method === "tools/list") {
    const tools = MCP_TOOLS.filter((tool) => principal.scopes.includes(tool.scope)).map(({ scope: _scope, ...tool }) => tool);
    return { status: 200, body: { jsonrpc: "2.0", id: id ?? null, result: { tools } } };
  }
  if (method === "tools/call") {
    const params = isRecord(raw.params) ? raw.params : {};
    const name = params.name;
    const args = isRecord(params.arguments) ? params.arguments : {};
    if (typeof name !== "string") return { status: 200, body: rpcError(id, -32602, "Esperava \"params.name\" com o nome da ferramenta.") };
    const scope = MCP_TOOLS.find((tool) => tool.name === name)?.scope;
    if (scope !== undefined && !principal.scopes.includes(scope)) {
      return { status: 200, body: rpcError(id, -32003, `O token não tem o escopo "${scope}", que esta ferramenta exige.`, { code: "insufficient_scope", scope }) };
    }
    try {
      // O rastro da leitura vai na mesma transação: argumento recusado desfaz os dois, e leitura
      // atendida nunca fica sem registro de qual token leu o quê.
      const data = await withOrg(deps.db, principal.organizationId, async (q) => {
        const result = await runTool(q, name, args);
        await recordOrgEvent(q, "mcp_tool_called", { tokenId: principal.tokenId, tool: name, ...(name === "ler_ligacao" ? { callId: args.id } : {}) }, deps.clock.now());
        return result;
      });
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id: id ?? null,
          result: { content: [{ type: "text", text: JSON.stringify(data) }] },
        },
      };
    } catch (error) {
      if (error instanceof McpInvalidParams) return { status: 200, body: rpcError(id, -32602, error.message) };
      throw error;
    }
  }
  return { status: 200, body: rpcError(id, -32601, `Método não suportado: ${JSON.stringify(method)}.`) };
}
