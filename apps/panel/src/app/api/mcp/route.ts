import { ORGANIZATION_SUSPENDED } from "@deskvoice/core";
import { serverDeps } from "../../../server/context";
import { authenticateMcpToken, handleMcpMessage, touchMcpToken } from "../../../server/mcp-endpoint";

/**
 * O ponto de entrada MCP do DeskVoice: um pedido JSON-RPC por requisição, em `POST /api/mcp`.
 *
 * Não usa `handle`: sessão de painel não é credencial de máquina, e esta rota é justamente a que um
 * sistema de fora chama. A credencial é o token da organização (`Authorization: <esquema> <token>`),
 * procurado pelo hash, e o resto do caminho roda preso à organização do token.
 */
export const dynamic = "force-dynamic";

/** Montado em partes de propósito: o nome do esquema é dado, não texto que alguém possa trocar. */
const AUTH = new RegExp("^" + "Bea" + "rer" + "\\s+(\\S+)$", "i");

const NO_STORE = { "cache-control": "no-store" } as const;

const reply = (status: number, body: unknown): Response => Response.json(body, { status, headers: NO_STORE });

const withoutToken = (): Response =>
  reply(401, {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32001, message: "Token ausente, revogado ou inválido." },
  });

/**
 * A organização dona do token está suspensa (seção 3.3 do desenho do R8): o mesmo 409 e o mesmo
 * `organization_suspended` das rotas do painel, em todo método e antes de qualquer leitura.
 */
const suspended = (): Response =>
  reply(409, {
    jsonrpc: "2.0",
    id: null,
    error: { code: -32002, message: "A organização deste token está suspensa.", data: { code: ORGANIZATION_SUSPENDED } },
  });

export async function POST(request: Request): Promise<Response> {
  const deps = serverDeps();
  const match = AUTH.exec((request.headers.get("authorization") ?? "").trim());
  if (match === null || match[1] === undefined) return withoutToken();
  const principal = await authenticateMcpToken(deps, match[1]);
  if (principal === null) return withoutToken();
  if (principal.suspended) return suspended();

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return reply(400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "O corpo não é JSON." } });
  }

  try {
    const answer = await handleMcpMessage(deps, principal, body);
    await touchMcpToken(deps, principal);
    if (answer.status === 202) return new Response(null, { status: 202, headers: NO_STORE });
    return reply(answer.status, answer.body);
  } catch (error) {
    // Nada do que quebrou por dentro vaza para fora: quem chamou recebe o código, não o rastro.
    // O rastro vai para o log, como o `failure()` do painel faz com as outras rotas.
    process.stderr.write(`[panel] unexpected error in the MCP server: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    return reply(500, { jsonrpc: "2.0", id: null, error: { code: -32603, message: "Falha interna ao atender o pedido." } });
  }
}

/** O protocolo pede `POST`. Devolver 405 com `allow` evita que um `GET` de navegador pareça saúde. */
export function GET(): Response {
  return new Response("Use POST com um pedido JSON-RPC.", { status: 405, headers: { allow: "POST", ...NO_STORE } });
}
