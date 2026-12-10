import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fakeLookup } from "../../test/helpers";
import { OAUTH_CLIENT_ID, OAUTH_ISSUER, OAUTH_REDIRECT, OAUTH_RESOURCE, fakeOAuth } from "../../test/oauth-server";
import { SafeFetchRedirectError, UnsafeDestinationError } from "../net/safe-fetch";
import {
  McpOAuthError,
  MCP_OAUTH_MAX_SCOPES,
  authorizeUrl,
  createPkce,
  createState,
  discoverAuthorization,
  discoverAuthorizationServer,
  discoverProtectedResource,
  exchangeCode,
  refreshAccessToken,
  registerClient,
  resourceMetadataFromHeader,
  tokenExpired,
  wellKnownUrl,
} from "./oauth";

const FIXED_NOW = new Date("2030-01-01T00:00:00.000Z");

const net = (fake: { fetch: typeof fetch }, timeouts: { timeoutMs?: number } = {}) => ({ fetch: fake.fetch, lookup: fakeLookup(), timeoutMs: timeouts.timeoutMs ?? 2000 });
const base64url = (value: Buffer) => value.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

describe("endereços e cabeçalho de autorização", () => {
  it("o endereço bem conhecido entra entre o host e o caminho, não no fim", () => {
    expect(wellKnownUrl("https://mcp.example.com/mcp", "oauth-protected-resource")).toBe("https://mcp.example.com/.well-known/oauth-protected-resource/mcp");
    expect(wellKnownUrl("https://auth.example.com/", "oauth-authorization-server")).toBe("https://auth.example.com/.well-known/oauth-authorization-server");
    expect(wellKnownUrl("https://auth.example.com/tenant/a/", "openid-configuration")).toBe("https://auth.example.com/.well-known/openid-configuration/tenant/a");
  });

  it("lê o `resource_metadata` do WWW-Authenticate e ignora cabeçalho sem ele", () => {
    expect(resourceMetadataFromHeader('Bearer error="invalid_token", resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"')).toBe(
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp",
    );
    expect(resourceMetadataFromHeader('Bearer realm="mcp"')).toBeUndefined();
    expect(resourceMetadataFromHeader(undefined)).toBeUndefined();
  });
});

describe("descoberta", () => {
  it("acha o recurso protegido e o servidor de autorização pelo caminho bem conhecido", async () => {
    const fake = fakeOAuth();
    const found = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    expect(found.resource.resource).toBe(OAUTH_RESOURCE);
    expect(found.resource.authorizationServers).toEqual([OAUTH_ISSUER]);
    expect(found.resource.scopesSupported).toEqual(["mcp:read", "mcp:write"]);
    expect(found.server.issuer).toBe(OAUTH_ISSUER);
    expect(found.server.tokenEndpoint).toBe(`${OAUTH_ISSUER}/token`);
    expect(found.server.registrationEndpoint).toBe(`${OAUTH_ISSUER}/register`);
  });

  it("sem metadado publicado, usa o 401 do próprio servidor MCP", async () => {
    const fake = fakeOAuth({ metadataOnlyInHeader: true });
    const resource = await discoverProtectedResource(OAUTH_RESOURCE, net(fake));
    expect(resource.authorizationServers).toEqual([OAUTH_ISSUER]);
    expect(fake.requests.map((request) => request.url)).toContain(OAUTH_RESOURCE);
  });

  it("segue o endereço que o 401 anunciou, mesmo quando ele não é o bem conhecido", async () => {
    const fake = fakeOAuth({ metadataOnlyInHeader: true, headerPointsElsewhere: true });
    const resource = await discoverProtectedResource(OAUTH_RESOURCE, net(fake));
    expect(resource.resource).toBe(OAUTH_RESOURCE);
    expect(fake.requests.filter((request) => request.url.startsWith("https://mcp.example.com/.well-known/"))).toHaveLength(2);
  });

  it("cai para OpenID Discovery quando o caminho RFC 8414 não existe", async () => {
    const fake = fakeOAuth({ oidcOnly: true });
    const server = await discoverAuthorizationServer(OAUTH_ISSUER, net(fake));
    expect(server.tokenEndpoint).toBe(`${OAUTH_ISSUER}/token`);
    expect(fake.requests.map((request) => request.url)).toEqual([
      "https://auth.example.com/.well-known/oauth-authorization-server",
      "https://auth.example.com/.well-known/openid-configuration",
    ]);
  });

  it("servidor que não publica nada é erro de autorização, não de rede", async () => {
    const fake = fakeOAuth({ metadataOnlyInHeader: true });
    await expect(discoverProtectedResource("https://mcp.example.com/outro", net(fake))).rejects.toBeInstanceOf(McpOAuthError);
  });
});

describe("registro dinâmico do cliente", () => {
  it("registra um cliente público e devolve o identificador", async () => {
    const fake = fakeOAuth();
    const { server } = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    await expect(registerClient(server, { redirectUri: OAUTH_REDIRECT, clientName: "DeskVoice" }, net(fake))).resolves.toBe(OAUTH_CLIENT_ID);
    const registration = fake.requests.find((request) => request.url === `${OAUTH_ISSUER}/register`);
    const sent = JSON.parse(registration?.body ?? "{}");
    expect(sent).toMatchObject({
      client_name: "DeskVoice",
      redirect_uris: [OAUTH_REDIRECT],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });

  it("servidor sem registro dinâmico é erro alto", async () => {
    const fake = fakeOAuth({ noRegistration: true });
    const { server } = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    await expect(registerClient(server, { redirectUri: OAUTH_REDIRECT, clientName: "DeskVoice" }, net(fake))).rejects.toBeInstanceOf(McpOAuthError);
  });
});

describe("PKCE, estado e URL de autorização", () => {
  it("o desafio é o SHA-256 do verificador, em base64url", () => {
    const { verifier, challenge } = createPkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(challenge).toBe(base64url(createHash("sha256").update(verifier).digest()));
    expect(createPkce().verifier).not.toBe(verifier);
  });

  it("o estado é único e cabe na URL", () => {
    const one = createState();
    expect(one).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(createState()).not.toBe(one);
  });

  it("a URL leva código, PKCE S256, estado, recurso e escopos", async () => {
    const fake = fakeOAuth();
    const { resource, server } = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    const { challenge } = createPkce();
    const target = new URL(
      authorizeUrl(server, {
        clientId: OAUTH_CLIENT_ID,
        redirectUri: OAUTH_REDIRECT,
        state: "estado-1",
        challenge,
        resource: resource.resource,
        scopes: ["mcp:read", "mcp:write"],
      }),
    );
    expect(target.origin + target.pathname).toBe(`${OAUTH_ISSUER}/authorize`);
    expect(Object.fromEntries(target.searchParams)).toMatchObject({
      response_type: "code",
      client_id: OAUTH_CLIENT_ID,
      redirect_uri: OAUTH_REDIRECT,
      state: "estado-1",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: OAUTH_RESOURCE,
      scope: "mcp:read mcp:write",
    });
  });

  it("escopo acima do teto é cortado, não recusado", async () => {
    const fake = fakeOAuth();
    const { resource, server } = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    const scopes = Array.from({ length: MCP_OAUTH_MAX_SCOPES + 5 }, (_value, index) => `s${index}`);
    const target = new URL(authorizeUrl(server, { clientId: "c", redirectUri: OAUTH_REDIRECT, state: "s", challenge: "ch", resource: resource.resource, scopes }));
    expect(target.searchParams.get("scope")?.split(" ")).toHaveLength(MCP_OAUTH_MAX_SCOPES);
  });
});

describe("troca e renovação", () => {
  it("troca o código pelo token, com verificador, recurso e prazo calculado", async () => {
    const fake = fakeOAuth({ expectCode: "codigo-1", expiresIn: 3600, issueRefresh: true });
    const { server } = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    const tokens = await exchangeCode(server, { clientId: OAUTH_CLIENT_ID, code: "codigo-1", verifier: "v".repeat(64), redirectUri: OAUTH_REDIRECT, resource: OAUTH_RESOURCE }, net(fake), new Date("2030-01-01T00:00:00.000Z"));
    expect(tokens).toEqual({ accessToken: "tok-de-acesso", refreshToken: "tok-de-renovacao", expiresAt: "2030-01-01T01:00:00.000Z", scope: "mcp:read" });
    const sent = new URLSearchParams(fake.requests.find((request) => request.url === `${OAUTH_ISSUER}/token`)?.body ?? "");
    expect(Object.fromEntries(sent)).toMatchObject({ grant_type: "authorization_code", code: "codigo-1", code_verifier: "v".repeat(64), resource: OAUTH_RESOURCE, redirect_uri: OAUTH_REDIRECT });
  });

  it("código recusado vira erro com o código do servidor, sem o corpo inteiro", async () => {
    const fake = fakeOAuth({ expectCode: "codigo-1" });
    const { server } = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    const failure = exchangeCode(server, { clientId: "c", code: "codigo-errado", verifier: "v".repeat(64), redirectUri: OAUTH_REDIRECT, resource: OAUTH_RESOURCE }, net(fake), FIXED_NOW);
    await expect(failure).rejects.toBeInstanceOf(McpOAuthError);
    await expect(failure).rejects.toMatchObject({ code: "invalid_grant" });
  });

  it("renova com o token de renovação e devolve o novo acesso", async () => {
    const fake = fakeOAuth({ expiresIn: 60 });
    const { server } = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    const renewed = await refreshAccessToken(server, { clientId: "c", refreshToken: "tok-de-renovacao", resource: OAUTH_RESOURCE }, net(fake), new Date("2030-01-01T00:00:00.000Z"));
    expect(renewed.accessToken).toBe("tok-renovado");
    const sent = new URLSearchParams(fake.requests.find((request) => request.url === `${OAUTH_ISSUER}/token`)?.body ?? "");
    expect(Object.fromEntries(sent)).toMatchObject({ grant_type: "refresh_token", refresh_token: "tok-de-renovacao" });
  });

  it("renovação recusada vira erro com o código do servidor", async () => {
    const fake = fakeOAuth({ refreshFails: true });
    const { server } = await discoverAuthorization(OAUTH_RESOURCE, net(fake));
    await expect(refreshAccessToken(server, { clientId: "c", refreshToken: "velho", resource: OAUTH_RESOURCE }, net(fake), FIXED_NOW)).rejects.toMatchObject({ name: "McpOAuthError", code: "invalid_grant" });
  });

  it("endereço privado nos metadados é recusado antes de qualquer pedido", async () => {
    const fake = fakeOAuth();
    const lookup = fakeLookup({ "mcp.example.com": ["10.0.0.5"] });
    await expect(discoverProtectedResource(OAUTH_RESOURCE, { fetch: fake.fetch, lookup, timeoutMs: 2000 })).rejects.toBeInstanceOf(UnsafeDestinationError);
    expect(fake.requests).toHaveLength(0);
  });
});

describe("quem publicou os metadados", () => {
  it.each(["issuer", "authorization_endpoint", "token_endpoint", "registration_endpoint"])("recusa %s sem https", async (field) => {
    const fake = fakeOAuth({ serverPatch: { [field]: `http://auth.example.com/${field}` } });
    await expect(discoverAuthorizationServer(OAUTH_ISSUER, net(fake))).rejects.toThrow(`expected shape (${field})`);
  });

  it("recusa o `resource` sem https", async () => {
    const fake = fakeOAuth({ resourcePatch: { resource: "http://mcp.example.com/mcp" } });
    await expect(discoverProtectedResource(OAUTH_RESOURCE, net(fake))).rejects.toThrow("expected shape (resource)");
  });

  it.each([
    ["outra origem", "https://outro.example.com/mcp"],
    ["caminho que não cobre o do servidor", "https://mcp.example.com/outro"],
    ["prefixo que não fecha um segmento", "https://mcp.example.com/mc"],
  ])("recusa o `resource` de %s, sem pedido seguinte", async (_case, resource) => {
    const fake = fakeOAuth({ resourcePatch: { resource } });
    await expect(discoverAuthorization(OAUTH_RESOURCE, net(fake))).rejects.toMatchObject({ name: "McpOAuthError", code: "resource_mismatch" });
    expect(fake.requests.map((request) => request.url)).toEqual([wellKnownUrl(OAUTH_RESOURCE, "oauth-protected-resource")]);
  });

  it("recusa o `resource` alheio também quando o metadado veio do 401", async () => {
    const fake = fakeOAuth({ resourcePatch: { resource: "https://outro.example.com/mcp" }, metadataOnlyInHeader: true });
    await expect(discoverAuthorization(OAUTH_RESOURCE, net(fake))).rejects.toMatchObject({ code: "resource_mismatch" });
    expect(fake.requests.some((request) => request.url.startsWith(OAUTH_ISSUER))).toBe(false);
  });

  it("recusa o `resource_metadata` do 401 fora da origem do servidor, antes de pedi-lo", async () => {
    const fake = fakeOAuth({ metadataOnlyInHeader: true });
    const elsewhere = "https://outro.example.com/.well-known/oauth-protected-resource/mcp";
    const announcing = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const response = await fake.fetch(input, init);
      if (response.status !== 401) return response;
      return new Response("", { status: 401, headers: { "www-authenticate": `Bearer resource_metadata="${elsewhere}"` } });
    }) as typeof fetch;
    await expect(discoverProtectedResource(OAUTH_RESOURCE, net({ fetch: announcing }))).rejects.toMatchObject({ name: "McpOAuthError", code: "resource_metadata_origin" });
    expect(fake.requests.map((request) => request.url)).not.toContain(elsewhere);
  });

  it("aceita o `resource` que cobre o caminho do servidor", async () => {
    const fake = fakeOAuth({ resourcePatch: { resource: "https://mcp.example.com/" } });
    await expect(discoverProtectedResource(OAUTH_RESOURCE, net(fake))).resolves.toMatchObject({ resource: "https://mcp.example.com/" });
  });

  it.each([
    ["RFC 8414", false],
    ["OpenID Discovery", true],
  ])("recusa o `issuer` diferente do consultado (%s)", async (_case, oidcOnly) => {
    const fake = fakeOAuth({ serverPatch: { issuer: "https://outro.example.com" }, oidcOnly });
    await expect(discoverAuthorizationServer(OAUTH_ISSUER, net(fake))).rejects.toMatchObject({ name: "McpOAuthError", code: "issuer_mismatch" });
  });

  it("não segue redirecionamento, nem no metadado nem no token", async () => {
    const fake = fakeOAuth();
    const elsewhere = "https://outro.example.com/metadado";
    const redirecting = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === wellKnownUrl(OAUTH_RESOURCE, "oauth-protected-resource") || url === `${OAUTH_ISSUER}/token`) {
        return new Response("", { status: 302, headers: { location: elsewhere } });
      }
      return fake.fetch(input, init);
    }) as typeof fetch;
    await expect(discoverProtectedResource(OAUTH_RESOURCE, net({ fetch: redirecting }))).rejects.toBeInstanceOf(SafeFetchRedirectError);
    const server = await discoverAuthorizationServer(OAUTH_ISSUER, net({ fetch: redirecting }));
    await expect(refreshAccessToken(server, { clientId: "c", refreshToken: "r", resource: OAUTH_RESOURCE }, net({ fetch: redirecting }), FIXED_NOW)).rejects.toBeInstanceOf(SafeFetchRedirectError);
    expect(fake.requests.map((request) => request.url)).not.toContain(elsewhere);
  });
});

describe("validade do token", () => {
  it("vence no prazo, com margem para renovar antes de usar", () => {
    const now = new Date("2030-01-01T00:00:00.000Z");
    expect(tokenExpired({ expiresAt: "2030-01-01T02:00:00.000Z" }, now)).toBe(false);
    expect(tokenExpired({ expiresAt: "2030-01-01T00:00:10.000Z" }, now)).toBe(true);
    expect(tokenExpired({}, now)).toBe(false);
    expect(tokenExpired({ expiresAt: "ontem" }, now)).toBe(true);
  });
});
