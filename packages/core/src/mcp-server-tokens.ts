import { hashToken } from "./password";
import type { Db } from "./types";
import { withSystem } from "./with-org";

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
    q.one<{ id: string; organization_id: string; scopes: string[] }>(
      "select id, organization_id, scopes from mcp_server_tokens where token_hash = $1 and revoked_at is null",
      [hashToken(token)],
    ),
  );
  return found === null ? null : { tokenId: found.id, organizationId: found.organization_id, scopes: found.scopes };
}

/**
 * Carimba o uso do token. Falhar aqui nunca derruba a chamada: quem chamou já provou quem é, e o
 * carimbo é conveniência da tela — não pode virar motivo para recusar uma leitura legítima.
 */
export async function markMcpServerTokenUsed(db: Db, tokenId: string): Promise<void> {
  try {
    await withSystem(db, (q) => q.exec("update mcp_server_tokens set last_used_at = now() where id = $1", [tokenId]));
  } catch {
    // silêncio proposital: o uso do token não depende de gravar o uso
  }
}
