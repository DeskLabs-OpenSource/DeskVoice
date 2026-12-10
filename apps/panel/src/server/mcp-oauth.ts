/**
 * O fluxo OAuth dos servidores MCP, do lado do painel: inicia (descoberta, registro do cliente, PKCE) e
 * conclui (troca do código pelo token). O que fica entre os dois passos é o pendente de uso único, guardado
 * na própria organização, com o verificador PKCE cifrado.
 *
 * O `state` leva o identificador da organização depois de um ponto. Não é segredo: quem chega no callback
 * sem uma entrada pendente correspondente não troca código nenhum, e o verificador é o que torna o código
 * inútil para quem interceptar a URL. Guardar o pendente por organização evita uma leitura atravessando
 * organizações só para descobrir de quem é o `state`.
 */
import { decryptSecret, encryptSecret, storableJsonText, withOrg, type Db, type OrgQuery } from "@deskvoice/core";
import { loadMcpServers } from "@deskvoice/tools/mcp-servers";
import {
  authorizeUrl,
  createPkce,
  createState,
  discoverAuthorization,
  exchangeCode,
  registerClient,
  type OAuthTokens,
} from "@deskvoice/tools/mcp-oauth";
import { z } from "zod";
import { ApiError, type ServerDeps } from "./context";
import { saveOAuth } from "./mcp-servers";

/** Onde os fluxos em andamento ficam, por organização. Chave própria: o PUT genérico não a alcança. */
export const MCP_OAUTH_PENDING_KEY = "mcp.oauthPending";
/** Quanto tempo o operador tem para concluir a autorização no navegador. */
export const MCP_OAUTH_TTL_MS = 10 * 60 * 1000;
/** Quantos fluxos ficam pendentes ao mesmo tempo; o mais antigo sai. */
export const MCP_OAUTH_MAX_PENDING = 5;
/** O caminho público do callback, montado sobre `publicUrl`. */
export const MCP_OAUTH_CALLBACK_PATH = "/api/v1/mcp-oauth/callback";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const pendingSchema = z.object({
  state: z.string().min(16).max(200),
  slug: z.string().regex(/^[a-z0-9]{1,16}$/),
  /** Cifrado com `encryptSecret`: o verificador PKCE nunca fica em claro. */
  verifier: z.string().min(1),
  clientId: z.string().min(1).max(500),
  redirectUri: z.url({ protocol: /^https?$/ }),
  resource: z.url({ protocol: /^https?$/ }),
  scopes: z.array(z.string().max(200)).max(20),
  issuer: z.url({ protocol: /^https?$/ }),
  authorizationEndpoint: z.url({ protocol: /^https?$/ }),
  tokenEndpoint: z.url({ protocol: /^https?$/ }),
  registrationEndpoint: z.url({ protocol: /^https?$/ }).optional(),
  createdAt: z.iso.datetime({ offset: true }),
});

type Pending = z.infer<typeof pendingSchema>;

const storedPending = z.array(pendingSchema);

async function readPending(q: OrgQuery): Promise<Pending[]> {
  const row = await q.one<{ value: unknown }>("select value from settings where key = $1", [MCP_OAUTH_PENDING_KEY]);
  if (row === null) return [];
  const parsed = storedPending.safeParse(row.value);
  // Pendente fora da forma é apagado, não erro alto: é rascunho de um fluxo que pode ser refeito na tela.
  return parsed.success ? parsed.data : [];
}

async function writePending(q: OrgQuery, deps: ServerDeps, flows: Pending[]): Promise<void> {
  if (flows.length === 0) {
    await q.exec("delete from settings where key = $1", [MCP_OAUTH_PENDING_KEY]);
    return;
  }
  await q.exec(
    `insert into settings (organization_id, key, value, secret, updated_at) values ($1, $2, $3, true, $4)
     on conflict (organization_id, key) do update set value = excluded.value, secret = excluded.secret, updated_at = excluded.updated_at`,
    [q.organizationId, MCP_OAUTH_PENDING_KEY, storableJsonText(flows), deps.clock.now()],
  );
}

/** Tira o que venceu: o pendente velho não serve para trocar código. */
const alive = (flows: Pending[], now: Date): Pending[] => flows.filter((flow) => now.getTime() - Date.parse(flow.createdAt) < MCP_OAUTH_TTL_MS);

export interface StartedOAuth {
  authorizeUrl: string;
  /** `true` quando o cliente foi registrado agora; a tela não precisa mostrar nada, é para o teste. */
  registered: boolean;
}

/**
 * Começa o fluxo: descobre os metadados, registra o cliente quando o servidor oferece registro dinâmico,
 * guarda o pendente e devolve a URL para onde o navegador do operador vai.
 */
export async function startOAuth(q: OrgQuery, deps: ServerDeps, input: { slug: string; scopes?: string[] }): Promise<StartedOAuth> {
  const servers = await loadMcpServers(q, deps.secretKey);
  const server = servers.find((item) => item.slug === input.slug);
  if (server === undefined) throw new ApiError(404, "not_found", "Not found.");
  const redirectUri = `${deps.publicUrl}${MCP_OAUTH_CALLBACK_PATH}`;
  const { resource, server: authorization } = await discoverAuthorization(server.url, deps).catch((error: unknown) => {
    throw new ApiError(400, "oauth_unavailable", error instanceof Error ? error.message : "the MCP server does not publish authorization metadata");
  });
  const previous = server.oauth;
  const registered = previous?.clientId === undefined;
  const clientId =
    previous?.clientId ??
    (await registerClient(authorization, { redirectUri, clientName: `DeskVoice (${server.label})` }, deps).catch((error: unknown) => {
      throw new ApiError(400, "oauth_registration_failed", error instanceof Error ? error.message : "dynamic client registration failed");
    }));
  const scopes = (input.scopes ?? previous?.scopes ?? []).slice(0, 20);
  const { verifier, challenge } = createPkce();
  const state = `${createState()}.${q.organizationId}`;
  const flow: Pending = {
    state,
    slug: server.slug,
    verifier: encryptSecret(verifier, deps.secretKey),
    clientId,
    redirectUri,
    resource: resource.resource,
    scopes,
    issuer: authorization.issuer,
    authorizationEndpoint: authorization.authorizationEndpoint,
    tokenEndpoint: authorization.tokenEndpoint,
    ...(authorization.registrationEndpoint !== undefined && { registrationEndpoint: authorization.registrationEndpoint }),
    createdAt: deps.clock.now().toISOString(),
  };
  const now = deps.clock.now();
  await writePending(q, deps, [...alive(await readPending(q), now), flow].slice(-MCP_OAUTH_MAX_PENDING));
  return { authorizeUrl: authorizeUrl(authorization, { clientId, redirectUri, state, challenge, resource: resource.resource, scopes }), registered };
}

/**
 * Conclui o fluxo: confere o `state` contra o pendente (uso único, validade curta), troca o código pelo
 * token e grava a conexão na linha do servidor, cifrada. Devolve o `slug` para a tela voltar nele.
 */
export async function finishOAuth(deps: ServerDeps, input: { code: string; state: string }): Promise<{ slug: string }> {
  const organizationId = input.state.split(".").at(-1);
  if (organizationId === undefined || !UUID.test(organizationId)) throw new ApiError(400, "invalid_state", "The authorization state is not valid.");
  return withOrg(deps.db as Db, organizationId, async (q) => {
    const now = deps.clock.now();
    const flows = alive(await readPending(q), now);
    const flow = flows.find((item) => item.state === input.state);
    if (flow === undefined) throw new ApiError(400, "invalid_state", "The authorization state expired or was already used.");
    // Uso único: o pendente sai antes da troca, então o mesmo `state` não troca um segundo código.
    await writePending(q, deps, flows.filter((item) => item.state !== input.state));
    const tokens = await exchangeCode(
      { issuer: flow.issuer, authorizationEndpoint: flow.authorizationEndpoint, tokenEndpoint: flow.tokenEndpoint, scopesSupported: [], ...(flow.registrationEndpoint !== undefined && { registrationEndpoint: flow.registrationEndpoint }) },
      { clientId: flow.clientId, code: input.code, verifier: decryptSecret(flow.verifier, deps.secretKey), redirectUri: flow.redirectUri, resource: flow.resource },
      deps,
    ).catch((error: unknown) => {
      throw new ApiError(400, "oauth_exchange_failed", error instanceof Error ? error.message : "the authorization server refused the code");
    });
    await saveOAuth(q, deps, flow.slug, {
      issuer: flow.issuer,
      authorizationEndpoint: flow.authorizationEndpoint,
      tokenEndpoint: flow.tokenEndpoint,
      clientId: flow.clientId,
      resource: flow.resource,
      scopes: flow.scopes,
      ...(flow.registrationEndpoint !== undefined && { registrationEndpoint: flow.registrationEndpoint }),
      tokens,
    });
    return { slug: flow.slug };
  });
}

/** O que a tela mostra do OAuth de um servidor: nunca o token. */
export interface McpOAuthView {
  connected: boolean;
  expired: boolean;
  issuer?: string;
  scopes: string[];
  /** `true` quando o servidor oferece registro dinâmico: a tela pode oferecer "conectar" sem cadastro manual. */
  canRegister: boolean;
}

export function oauthView(server: { oauth?: { issuer: string; scopes: string[]; tokens?: OAuthTokens; registrationEndpoint?: string }; oauthExpired?: boolean }): McpOAuthView | undefined {
  if (server.oauth === undefined) return undefined;
  return {
    connected: server.oauth.tokens?.accessToken !== undefined,
    expired: server.oauthExpired === true,
    issuer: server.oauth.issuer,
    scopes: server.oauth.scopes,
    canRegister: server.oauth.registrationEndpoint !== undefined,
  };
}

/** A chave do teste de fumaça: o caminho público que a tela usa. */
export const MCP_OAUTH_CALLBACK_URL = (publicUrl: string): string => `${publicUrl}${MCP_OAUTH_CALLBACK_PATH}`;
