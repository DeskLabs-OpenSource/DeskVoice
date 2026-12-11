import { hashToken } from "./password";
import type { Db } from "./types";
import { withOrg, withSystem } from "./with-org";

/**
 * O token do servidor MCP: a credencial de máquina que um sistema de fora usa para operar o DeskVoice
 * (o sentido inverso do cliente de `packages/tools/src/mcp`).
 *
 * A busca atravessa organizações por necessidade: o pedido chega sem sessão e é o hash que diz de quem
 * ele é. Por isso mora aqui, com teste de isolamento, e não dentro da rota — a regra da casa é que
 * `withSystem` só aparece em `packages/core`, onde a exceção é medida.
 */

export interface McpServerPrincipal {
  tokenId: string;
  organizationId: string;
  scopes: string[];
  /**
   * A organização dona do token está suspensa (seção 3.3 do desenho do R8). O token continua achado,
   * para a rota recusar com `organization_suspended`, e volta a valer quando ela for reativada.
   */
  suspended: boolean;
}

/** Token menor que isto não é token nosso: evita uma ida ao banco por palpite de scanner. */
export const MCP_SERVER_TOKEN_MIN_LENGTH = 24;

/**
 * Devolve a organização dona do token, ou `null` quando ele não existe, foi revogado ou nem parece
 * token. Os três casos devolvem `null` de propósito: distinguir entregaria a existência do valor.
 */
export async function findMcpServerToken(db: Db, token: string): Promise<McpServerPrincipal | null> {
  if (token.length < MCP_SERVER_TOKEN_MIN_LENGTH) return null;
  const found = await withSystem(db, (q) =>
    q.one<{ id: string; organization_id: string; scopes: string[]; suspended: boolean }>(
      `select t.id, t.organization_id, t.scopes, o.suspended_at is not null as suspended
         from mcp_server_tokens t join organizations o on o.id = t.organization_id
        where t.token_hash = $1 and t.revoked_at is null`,
      [hashToken(token)],
    ),
  );
  return found === null ? null : { tokenId: found.id, organizationId: found.organization_id, scopes: found.scopes, suspended: found.suspended };
}

/**
 * Carimba o uso do token, preso à organização dele (`withOrg`): só a busca pelo hash atravessa
 * organizações. Lança se o banco falhar; quem chama decide se isso derruba o pedido.
 */
export async function markMcpServerTokenUsed(db: Db, principal: Pick<McpServerPrincipal, "tokenId" | "organizationId">): Promise<void> {
  await withOrg(db, principal.organizationId, (q) => q.exec("update mcp_server_tokens set last_used_at = now() where id = $1", [principal.tokenId]));
}
