/**
 * Servidor de autorização falso, em processo: um `fetch` que responde os metadados do recurso protegido, os
 * metadados do servidor de autorização, o registro dinâmico do cliente e a troca/renovação de token. Cada
 * teste troca só o pedaço que quer quebrar, como no `mcp-server.ts`.
 */
import { wellKnownUrl } from "../src/mcp/oauth";

export const OAUTH_RESOURCE = "https://mcp.example.com/mcp";
export const OAUTH_ISSUER = "https://auth.example.com";
export const OAUTH_REDIRECT = "https://painel.example.com/api/v1/mcp-oauth/callback";
export const OAUTH_CLIENT_ID = "cliente-do-teste";

const RESOURCE_METADATA = "https://mcp.example.com/.well-known/oauth-protected-resource/separado";

export interface FakeOAuthOptions {
  /** O metadado não está no caminho bem conhecido: só no `WWW-Authenticate` do 401 do servidor. */
  metadataOnlyInHeader?: boolean;
  /** O `resource_metadata` do 401 aponta para outro endereço que o bem conhecido. */
  headerPointsElsewhere?: boolean;
  /** Não publica `registration_endpoint`. */
  noRegistration?: boolean;
  /** Só responde OpenID Discovery: o caminho RFC 8414 dá 404. */
  oidcOnly?: boolean;
  /** Recusa a troca quando o `code` não é este. */
  expectCode?: string;
  /** Segundos de validade do token de acesso. */
  expiresIn?: number;
  /** Devolve `refresh_token` na troca. */
  issueRefresh?: boolean;
  /** Recusa a renovação com `invalid_grant`. */
  refreshFails?: boolean;
  /** Campos trocados no metadado do recurso protegido. */
  resourcePatch?: Record<string, unknown>;
  /** Campos trocados no metadado do servidor de autorização. */
  serverPatch?: Record<string, unknown>;
}

export interface SeenOAuthRequest {
  url: string;
  method: string;
  body: string;
  headers: Record<string, string>;
}

export interface FakeOAuth {
  fetch: typeof fetch;
  requests: SeenOAuthRequest[];
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function fakeOAuth(options: FakeOAuthOptions = {}): FakeOAuth {
  const state: FakeOAuth = { fetch: undefined as unknown as typeof fetch, requests: [] };
  const resourceWellKnown = wellKnownUrl(OAUTH_RESOURCE, "oauth-protected-resource");
  const serverWellKnown = wellKnownUrl(OAUTH_ISSUER, "oauth-authorization-server");
  const oidcWellKnown = wellKnownUrl(OAUTH_ISSUER, "openid-configuration");

  const metadata = {
    resource: OAUTH_RESOURCE,
    authorization_servers: [OAUTH_ISSUER],
    scopes_supported: ["mcp:read", "mcp:write"],
    ...options.resourcePatch,
  };
  const serverMetadata = {
    issuer: OAUTH_ISSUER,
    authorization_endpoint: `${OAUTH_ISSUER}/authorize`,
    token_endpoint: `${OAUTH_ISSUER}/token`,
    scopes_supported: ["mcp:read", "mcp:write"],
    ...(options.noRegistration !== true && { registration_endpoint: `${OAUTH_ISSUER}/register` }),
    ...options.serverPatch,
  };

  state.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? "GET").toUpperCase();
    const body = typeof init?.body === "string" ? init.body : "";
    state.requests.push({ url, method, body, headers: { ...(init?.headers as Record<string, string>) } });

    if (url === resourceWellKnown) {
      if (options.metadataOnlyInHeader === true) return json({ error: "not_found" }, 404);
      return json(metadata);
    }
    if (options.headerPointsElsewhere === true && url === RESOURCE_METADATA) return json(metadata);
    if (options.metadataOnlyInHeader === true && url === RESOURCE_METADATA) return json(metadata);
    if (url === OAUTH_RESOURCE) {
      const announced = options.metadataOnlyInHeader === true || options.headerPointsElsewhere === true ? RESOURCE_METADATA : resourceWellKnown;
      return new Response("", { status: 401, headers: { "www-authenticate": `Bearer error="invalid_token", resource_metadata="${announced}"` } });
    }
    if (url === serverWellKnown) {
      if (options.oidcOnly === true) return json({ error: "not_found" }, 404);
      return json(serverMetadata);
    }
    if (url === oidcWellKnown) return json(serverMetadata);
    if (url === `${OAUTH_ISSUER}/register` && method === "POST") {
      if (options.noRegistration === true) return json({ error: "not_found" }, 404);
      return json({ client_id: OAUTH_CLIENT_ID, token_endpoint_auth_method: "none" }, 201);
    }
    if (url === `${OAUTH_ISSUER}/token` && method === "POST") {
      const form = new URLSearchParams(body);
      const grant = form.get("grant_type");
      if (grant === "authorization_code") {
        if (options.expectCode !== undefined && form.get("code") !== options.expectCode) return json({ error: "invalid_grant" }, 400);
        if (form.get("code_verifier") === null) return json({ error: "invalid_request" }, 400);
        return json({
          access_token: "tok-de-acesso",
          token_type: "Bearer",
          ...(options.expiresIn !== undefined && { expires_in: options.expiresIn }),
          ...(options.issueRefresh === true && { refresh_token: "tok-de-renovacao" }),
          scope: "mcp:read",
        });
      }
      if (grant === "refresh_token") {
        if (options.refreshFails === true) return json({ error: "invalid_grant" }, 400);
        return json({ access_token: "tok-renovado", token_type: "Bearer", ...(options.expiresIn !== undefined && { expires_in: options.expiresIn }) });
      }
      return json({ error: "unsupported_grant_type" }, 400);
    }
    return json({ error: "not_found" }, 404);
  }) as typeof fetch;
  return state;
}
