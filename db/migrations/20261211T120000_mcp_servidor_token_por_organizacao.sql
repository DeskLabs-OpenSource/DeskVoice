-- O token que um sistema de fora usa para operar o DeskVoice por MCP (o sentido inverso do cliente).
--
-- O banco guarda só o hash: o token em claro nasce uma vez e nunca mais volta. É a mesma regra do
-- token de sessão (`hashToken` em `packages/core/src/password.ts`) e do convite de equipe: quem
-- perde o token cria outro, porque não há como recuperar este.
--
-- O escopo viaja junto: a primeira fatia do servidor MCP é só leitura, e a coluna existe para a
-- fatia de escrita exigir `write` sem mudar o formato da credencial.
create table mcp_server_tokens (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations (id) on delete cascade,
  name text not null check (length(btrim(name)) > 0),
  token_hash text not null unique,
  scopes text[] not null default '{read}',
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  unique (organization_id, id)
);

-- A leitura por organização é a da tela; o uso (last_used_at) é por token.
create index mcp_server_tokens_org_idx on mcp_server_tokens (organization_id) where revoked_at is null;

-- Mesmo isolamento das outras tabelas com dono.
alter table mcp_server_tokens enable row level security;
alter table mcp_server_tokens force row level security;
create policy organization_isolation on mcp_server_tokens
  using (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid)
  with check (organization_id = nullif(current_setting('app.organization_id', true), '')::uuid);
grant select, insert, update, delete on mcp_server_tokens to deskvoice_app, deskvoice_system;
