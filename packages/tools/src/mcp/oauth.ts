/**
 * Autorização dos servidores MCP remotos, do lado do cliente: OAuth 2.1 por código de autorização com
 * PKCE (S256), descoberta de metadados (RFC 9728 para o recurso protegido, RFC 8414/OIDC para o servidor
 * de autorização) e registro dinâmico do cliente (RFC 7591) quando o servidor o oferece.
 *
 * O cliente MCP do produto autenticava só por segredo estático em cabeçalho; a especificação de MCP trata
 * servidor remoto como OAuth. Todo pedido daqui sai pela `safeFetch`: só http/https, endereço privado
 * recusado, sem seguir redirecionamento, com prazo e teto de bytes. Nenhuma função deste arquivo grava,
 * registra ou devolve token em log — quem guarda é a linha do servidor, cifrada.
 */
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { safeFetch, type SafeFetchOptions } from "../net/safe-fetch";

/** A rede que o módulo aceita em teste: `fetch`, `lookup` e prazo falsos. */
export type OAuthNet = Pick<SafeFetchOptions, "fetch" | "lookup" | "timeoutMs">;

/** Prazo de cada pedido de autorização. */
export const MCP_OAUTH_TIMEOUT_MS = 10_000;
/** Teto de bytes de cada resposta de metadados ou de token. */
export const MCP_OAUTH_MAX_BYTES = 64 * 1024;
/** Quantos escopos o operador pode pedir de uma vez. */
export const MCP_OAUTH_MAX_SCOPES = 20;

/** A autorização saiu do combinado: metadado fora da forma, HTTP de erro ou troca recusada. */
export class McpOAuthError extends Error {
  override name = "McpOAuthError";
  constructor(
    message: string,
    /**
     * O `error` que o servidor devolveu, quando veio (nunca o corpo inteiro, nunca um token), ou o motivo
     * da recusa local: `resource_mismatch`, `resource_metadata_origin` e `issuer_mismatch`.
     */
    readonly code?: string,
  ) {
    super(message);
  }
}

// Metadado e endpoint de autorização só por https (OAuth 2.1, RFC 8414 e RFC 9728).
const url = z.url({ protocol: /^https$/ });

const resourceMetadata = z.object({
  resource: url,
  authorization_servers: z.array(url).min(1),
  scopes_supported: z.array(z.string().min(1).max(200)).max(MCP_OAUTH_MAX_SCOPES * 4).optional(),
});

const authorizationServer = z.object({
  issuer: url,
  authorization_endpoint: url,
  token_endpoint: url,
  registration_endpoint: url.optional(),
  scopes_supported: z.array(z.string().min(1).max(200)).optional(),
});

const tokenResponse = z.object({
  access_token: z.string().min(1).max(8192),
  refresh_token: z.string().min(1).max(8192).optional(),
  expires_in: z.number().nonnegative().optional(),
  scope: z.string().max(2000).optional(),
  token_type: z.string().max(40).optional(),
});

/** O recurso protegido, como o servidor MCP se descreve (RFC 9728). */
export interface ProtectedResource {
  resource: string;
  authorizationServers: string[];
  scopesSupported: string[];
}

/** O servidor de autorização, no que o cliente precisa dele (RFC 8414 / OIDC). */
export interface OAuthServerMetadata {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopesSupported: string[];
}

/** O que fica guardado depois da troca. `expiresAt` é ISO com fuso, calculado do `expires_in`. */
export interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: string;
  scope?: string;
}

/**
 * O endereço bem conhecido do metadado, com o caminho do alvo preservado: RFC 8414 e RFC 9728 inserem
 * `/.well-known/<nome>` entre o host e o caminho (e não no fim).
 */
export function wellKnownUrl(target: string, name: "oauth-protected-resource" | "oauth-authorization-server" | "openid-configuration"): string {
  const parsed = new URL(target);
  const path = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = `/.well-known/${name}${path}`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

/** O `resource_metadata` do `WWW-Authenticate: Bearer ...` do 401. */
export function resourceMetadataFromHeader(header: string | null | undefined): string | undefined {
  if (!header) return undefined;
  const match = /resource_metadata="([^"]+)"/i.exec(header);
  return match?.[1];
}

async function getJson(target: string, net: OAuthNet, what: string): Promise<{ status: number; body: string; headers?: Record<string, string> }> {
  const response = await safeFetch(target, { method: "GET", headers: { accept: "application/json" } }, {
    fetch: net.fetch,
    lookup: net.lookup,
    timeoutMs: net.timeoutMs ?? MCP_OAUTH_TIMEOUT_MS,
    maxBytes: MCP_OAUTH_MAX_BYTES,
    redirect: "error",
    responseHeaders: ["www-authenticate"],
  });
  if (response.truncated) throw new McpOAuthError(`${what} from ${target} is larger than ${MCP_OAUTH_MAX_BYTES} bytes`);
  return { status: response.status, body: response.body, headers: response.headers };
}

function parseJson<T>(body: string, schema: z.ZodType<T>, what: string): T {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new McpOAuthError(`${what} is not valid JSON`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new McpOAuthError(`${what} does not have the expected shape (${parsed.error.issues[0]?.path.join(".") || "root"})`);
  return parsed.data;
}

/**
 * Os metadados do recurso protegido. Primeiro o caminho bem conhecido; se ele não existir, o `401` do
 * próprio servidor MCP, que traz `resource_metadata` no `WWW-Authenticate`. Um `redirect` nunca é seguido:
 * o endereço chamado tem de ser o final.
 */
export async function discoverProtectedResource(resourceUrl: string, net: OAuthNet = {}): Promise<ProtectedResource> {
  const wellKnown = wellKnownUrl(resourceUrl, "oauth-protected-resource");
  const direct = await getJson(wellKnown, net, "protected resource metadata");
  if (direct.status === 200) return protectedResourceFor(resourceUrl, direct.body);
  if (direct.status !== 404 && direct.status !== 401) throw new McpOAuthError(`protected resource metadata answered HTTP ${direct.status}`);
  // Sem metadado publicado: o 401 do MCP diz onde ele está. O pedido em si é recusado de propósito,
  // porque o cliente ainda não tem token.
  const probe = await safeFetch(resourceUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "deskvoice", version: "1" } } }),
  }, {
    fetch: net.fetch,
    lookup: net.lookup,
    timeoutMs: net.timeoutMs ?? MCP_OAUTH_TIMEOUT_MS,
    maxBytes: MCP_OAUTH_MAX_BYTES,
    redirect: "error",
    responseHeaders: ["www-authenticate"],
  });
  const announced = resourceMetadataFromHeader(probe.headers?.["www-authenticate"]);
  if (probe.status !== 401 || announced === undefined) throw new McpOAuthError(`the MCP server did not publish authorization metadata (HTTP ${probe.status})`);
  // O 401 só aponta para metadado na origem do próprio servidor cadastrado.
  if (!URL.canParse(announced) || new URL(announced).origin !== new URL(resourceUrl).origin) {
    throw new McpOAuthError(`the MCP server announced resource metadata outside its origin (${announced})`, "resource_metadata_origin");
  }
  const fromHeader = await getJson(announced, net, "protected resource metadata");
  if (fromHeader.status !== 200) throw new McpOAuthError(`protected resource metadata answered HTTP ${fromHeader.status}`);
  return protectedResourceFor(resourceUrl, fromHeader.body);
}

/**
 * O metadado só vale se descreve o servidor cadastrado (RFC 9728 §3.3): mesma origem, e o caminho do
 * servidor dentro do caminho do `resource`, segmento a segmento.
 */
function protectedResourceFor(resourceUrl: string, body: string): ProtectedResource {
  const parsed = parseJson(body, resourceMetadata, "protected resource metadata");
  const resource = new URL(parsed.resource);
  const server = new URL(resourceUrl);
  const prefix = resource.pathname.replace(/\/+$/, "");
  const covers = resource.origin === server.origin && (server.pathname === prefix || server.pathname.startsWith(`${prefix}/`));
  if (!covers) throw new McpOAuthError(`protected resource metadata describes ${parsed.resource}, not ${resourceUrl}`, "resource_mismatch");
  return { resource: parsed.resource, authorizationServers: parsed.authorization_servers, scopesSupported: parsed.scopes_supported ?? [] };
}

/** Os metadados do servidor de autorização: RFC 8414 e, de reserva, OpenID Connect Discovery. */
export async function discoverAuthorizationServer(issuer: string, net: OAuthNet = {}): Promise<OAuthServerMetadata> {
  for (const name of ["oauth-authorization-server", "openid-configuration"] as const) {
    const target = wellKnownUrl(issuer, name);
    const response = await getJson(target, net, "authorization server metadata");
    if (response.status === 404) continue;
    if (response.status !== 200) throw new McpOAuthError(`authorization server metadata answered HTTP ${response.status}`);
    const parsed = parseJson(response.body, authorizationServer, "authorization server metadata");
    // RFC 8414 §3.3 (e OpenID Discovery §4.3): o `issuer` publicado é idêntico ao consultado.
    if (parsed.issuer !== issuer) throw new McpOAuthError(`authorization server metadata names issuer ${parsed.issuer}, not ${issuer}`, "issuer_mismatch");
    return {
      issuer: parsed.issuer,
      authorizationEndpoint: parsed.authorization_endpoint,
      tokenEndpoint: parsed.token_endpoint,
      ...(parsed.registration_endpoint !== undefined && { registrationEndpoint: parsed.registration_endpoint }),
      scopesSupported: parsed.scopes_supported ?? [],
    };
  }
  throw new McpOAuthError(`no authorization server metadata at ${issuer}`);
}

/** Descoberta completa: do servidor MCP ao servidor de autorização que ele indica. */
export async function discoverAuthorization(resourceUrl: string, net: OAuthNet = {}): Promise<{ resource: ProtectedResource; server: OAuthServerMetadata }> {
  const resource = await discoverProtectedResource(resourceUrl, net);
  const first = resource.authorizationServers[0];
  if (first === undefined) throw new McpOAuthError("protected resource metadata lists no authorization server");
  return { resource, server: await discoverAuthorizationServer(first, net) };
}

/** Registro dinâmico do cliente (RFC 7591), público e sem segredo: o PKCE é quem protege a troca. */
export async function registerClient(server: OAuthServerMetadata, options: { redirectUri: string; clientName: string }, net: OAuthNet = {}): Promise<string> {
  if (server.registrationEndpoint === undefined) throw new McpOAuthError("the authorization server does not offer dynamic client registration");
  const response = await safeFetch(server.registrationEndpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: options.clientName,
      redirect_uris: [options.redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  }, {
    fetch: net.fetch,
    lookup: net.lookup,
    timeoutMs: net.timeoutMs ?? MCP_OAUTH_TIMEOUT_MS,
    maxBytes: MCP_OAUTH_MAX_BYTES,
    redirect: "error",
  });
  if (response.truncated) throw new McpOAuthError(`client registration is larger than ${MCP_OAUTH_MAX_BYTES} bytes`);
  if (response.status !== 200 && response.status !== 201) throw new McpOAuthError(`client registration answered HTTP ${response.status}`);
  const parsed = parseJson(response.body, z.object({ client_id: z.string().min(1).max(500) }), "client registration");
  return parsed.client_id;
}

const base64url = (value: Buffer): string => value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Par PKCE (S256): o verificador fica com o cliente, o desafio vai na URL. */
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(48));
  return { verifier, challenge: base64url(createHash("sha256").update(verifier).digest()) };
}

/** O `state` de uso único do callback. */
export function createState(): string {
  return base64url(randomBytes(24));
}

/** A URL para onde o navegador do operador vai. Nada dela vem do corpo do pedido. */
export function authorizeUrl(server: OAuthServerMetadata, params: { clientId: string; redirectUri: string; state: string; challenge: string; resource: string; scopes: readonly string[] }): string {
  const target = new URL(server.authorizationEndpoint);
  target.searchParams.set("response_type", "code");
  target.searchParams.set("client_id", params.clientId);
  target.searchParams.set("redirect_uri", params.redirectUri);
  target.searchParams.set("state", params.state);
  target.searchParams.set("code_challenge", params.challenge);
  target.searchParams.set("code_challenge_method", "S256");
  target.searchParams.set("resource", params.resource);
  if (params.scopes.length > 0) target.searchParams.set("scope", params.scopes.slice(0, MCP_OAUTH_MAX_SCOPES).join(" "));
  return target.toString();
}

async function tokenRequest(server: OAuthServerMetadata, form: Record<string, string>, net: OAuthNet, what: string, now: Date): Promise<OAuthTokens> {
  const response = await safeFetch(server.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
  }, {
    fetch: net.fetch,
    lookup: net.lookup,
    timeoutMs: net.timeoutMs ?? MCP_OAUTH_TIMEOUT_MS,
    maxBytes: MCP_OAUTH_MAX_BYTES,
    redirect: "error",
  });
  if (response.truncated) throw new McpOAuthError(`${what} is larger than ${MCP_OAUTH_MAX_BYTES} bytes`);
  if (!response.ok) {
    // Do corpo de erro só o código: nunca o corpo inteiro, que pode ecoar pedaço de credencial.
    let code: string | undefined;
    try {
      const parsed = z.object({ error: z.string().max(80) }).safeParse(JSON.parse(response.body));
      code = parsed.success ? parsed.data.error : undefined;
    } catch {
      code = undefined;
    }
    throw new McpOAuthError(`${what} answered HTTP ${response.status}`, code);
  }
  const parsed = parseJson(response.body, tokenResponse, what);
  return {
    accessToken: parsed.access_token,
    ...(parsed.refresh_token !== undefined && { refreshToken: parsed.refresh_token }),
    ...(parsed.expires_in !== undefined && { expiresAt: new Date(now.getTime() + parsed.expires_in * 1000).toISOString() }),
    ...(parsed.scope !== undefined && { scope: parsed.scope }),
  };
}

/** Troca o código de autorização pelo token. O `resource` vai no pedido (RFC 8707). */
export async function exchangeCode(server: OAuthServerMetadata, params: { clientId: string; code: string; verifier: string; redirectUri: string; resource: string }, net: OAuthNet = {}, now: Date = new Date()): Promise<OAuthTokens> {
  return tokenRequest(server, {
    grant_type: "authorization_code",
    code: params.code,
    code_verifier: params.verifier,
    client_id: params.clientId,
    redirect_uri: params.redirectUri,
    resource: params.resource,
  }, net, "token exchange", now);
}

/** Renova o token de acesso. Sem `refresh_token`, o servidor responde erro e a tela pede reconexão. */
export async function refreshAccessToken(server: OAuthServerMetadata, params: { clientId: string; refreshToken: string; resource: string }, net: OAuthNet = {}, now: Date = new Date()): Promise<OAuthTokens> {
  return tokenRequest(server, {
    grant_type: "refresh_token",
    refresh_token: params.refreshToken,
    client_id: params.clientId,
    resource: params.resource,
  }, net, "token refresh", now);
}

/** O token venceu (ou vence dentro de `marginMs`): hora de renovar antes de usar. */
export function tokenExpired(tokens: Pick<OAuthTokens, "expiresAt">, now: Date = new Date(), marginMs = 30_000): boolean {
  if (tokens.expiresAt === undefined) return false;
  const at = Date.parse(tokens.expiresAt);
  return !Number.isFinite(at) || at - marginMs <= now.getTime();
}
