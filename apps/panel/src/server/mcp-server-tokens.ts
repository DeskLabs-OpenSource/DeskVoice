import { randomBytes } from "node:crypto";
import { hashToken } from "@deskvoice/core";
import type { OrgQuery } from "@deskvoice/core";

/**
 * O token do servidor MCP visto pela tela (e pela API do painel): criar, listar e revogar.
 *
 * O valor em claro só existe na resposta da criação — o banco guarda o hash. É a mesma regra do
 * convite de equipe: quem perdeu o token cria outro. Esta fatia só emite escopo `read`, porque o
 * servidor ainda não tem ferramenta de escrita.
 */

/** Prefixo reconhecível: scanner de segredo sabe o que procurar, e o dono sabe o que vazou. */
export const MCP_TOKEN_PREFIX = "dvm_";
const SCOPES_DA_FATIA = ["read"] as const;

export interface ServerTokenView {
  id: string;
  name: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface ServerTokenCreated extends ServerTokenView {
  /** O valor em claro. Só aparece aqui, uma vez. */
  token: string;
}

const view = (row: {
  id: string;
  name: string;
  scopes: string[];
  created_at: Date;
  last_used_at: Date | null;
  revoked_at: Date | null;
}): ServerTokenView => ({
  id: row.id,
  name: row.name,
  scopes: row.scopes,
  createdAt: row.created_at.toISOString(),
  lastUsedAt: row.last_used_at === null ? null : row.last_used_at.toISOString(),
  revokedAt: row.revoked_at === null ? null : row.revoked_at.toISOString(),
});

export async function createServerToken(q: OrgQuery, name: string): Promise<ServerTokenCreated> {
  const token = `${MCP_TOKEN_PREFIX}${randomBytes(24).toString("base64url")}`;
  const row = await q.one<{ id: string; name: string; scopes: string[]; created_at: Date; last_used_at: Date | null; revoked_at: Date | null }>(
    `insert into mcp_server_tokens (organization_id, name, token_hash, scopes)
     values ($1, $2, $3, $4)
     returning id, name, scopes, created_at, last_used_at, revoked_at`,
    [q.organizationId, name, hashToken(token), [...SCOPES_DA_FATIA]],
  );
  if (row === null) throw new Error("token do servidor MCP não gravado");
  return { ...view(row), token };
}

export async function listServerTokens(q: OrgQuery): Promise<ServerTokenView[]> {
  const rows = await q.many<{ id: string; name: string; scopes: string[]; created_at: Date; last_used_at: Date | null; revoked_at: Date | null }>(
    `select id, name, scopes, created_at, last_used_at, revoked_at
       from mcp_server_tokens
      order by revoked_at nulls first, created_at desc`,
  );
  return rows.map(view);
}

/** Revoga (não apaga): a linha continua contando a história do que já foi usado. */
export async function revokeServerToken(q: OrgQuery, id: string): Promise<boolean> {
  const changed = await q.exec("update mcp_server_tokens set revoked_at = now() where id = $1 and revoked_at is null", [id]);
  return changed > 0;
}
