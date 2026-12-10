import type { RegisteredMcpServer } from "@deskvoice/tools/mcp-servers";
import { describe, expect, it } from "vitest";
import { ApiError } from "./context";
import { lookTools, refreshView, serverView } from "./mcp-servers";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const plain: RegisteredMcpServer = { slug: "erp", label: "ERP da loja", url: "https://mcp.example.com/mcp", fetchedAt: NOW.toISOString(), tools: [] };
const oauth = {
  issuer: "https://auth.example.com",
  authorizationEndpoint: "https://auth.example.com/authorize",
  tokenEndpoint: "https://auth.example.com/token",
  registrationEndpoint: "https://auth.example.com/register",
  clientId: "cliente-1",
  resource: "https://mcp.example.com/mcp",
  scopes: ["mcp:read"],
};
/** Como `loadMcpServers` entrega o servidor conectado: o token virou o cabeçalho `Bearer`. */
const connected = (expiresAt: string, refreshToken?: string): RegisteredMcpServer => ({
  ...plain,
  headerName: "Authorization",
  secret: "Bearer tok-de-acesso",
  oauth: { ...oauth, tokens: { accessToken: "tok-de-acesso", expiresAt, ...(refreshToken !== undefined && { refreshToken }) } },
});

describe("serverView com OAuth", () => {
  it("o servidor conectado por OAuth não diz segredo configurado: mostra a conexão, sem token", () => {
    const view = serverView(connected("2026-12-10T13:00:00.000Z", "tok-de-renovacao"), [], NOW);
    expect(view.secret).toEqual({ configured: false });
    expect(view.oauth).toEqual({ connected: true, expired: false, renewable: true, issuer: "https://auth.example.com", scopes: ["mcp:read"], canRegister: true });
    expect(JSON.stringify(view)).not.toContain("tok-");
    expect(JSON.stringify(view)).not.toContain("cliente-1");
  });

  it("vencido sem refresh_token: a tela sabe que só reconectando", () => {
    expect(serverView(connected("2026-12-10T11:00:00.000Z"), [], NOW).oauth).toMatchObject({ connected: true, expired: true, renewable: false });
  });

  it("sem OAuth, o segredo digitado continua aparecendo como configurado, e não há conexão", () => {
    const view = serverView({ ...plain, secret: "chave" }, [], NOW);
    expect(view.secret).toEqual({ configured: true });
    expect(view).not.toHaveProperty("oauth");
    expect(serverView(plain, [], NOW).secret).toEqual({ configured: false });
  });
});

describe("a busca diante do servidor que pede OAuth", () => {
  const URL = "https://mcp.example.com/mcp";
  const BEARER = 'Bearer resource_metadata="https://mcp.example.com/.well-known/oauth-protected-resource/mcp"';
  /** Um servidor que responde a todo pedido com o status e o `WWW-Authenticate` dados. */
  const refusing = (status: number, challenge?: string) => ({
    fetch: (async () => new Response("", { status, headers: challenge === undefined ? {} : { "www-authenticate": challenge } })) as typeof fetch,
    lookup: async () => ["93.184.216.34"],
  });
  const failure = (deps: ReturnType<typeof refusing>, secret?: string) =>
    lookTools(deps, { slug: "erp", url: URL, ...(secret !== undefined && { secret }) }).then(
      () => undefined,
      (error: unknown) => (error instanceof ApiError ? [error.status, error.code] : error),
    );

  it("sem credencial, o 401 com desafio Bearer devolve a lista vazia marcada, e a busca de novo leva a marca", async () => {
    const list = await lookTools(refusing(401, BEARER), { slug: "erp", url: URL });
    expect(list).toEqual({ tools: [], omitted: 0, incomplete: false, oauthRequired: true });
    expect(refreshView(plain, list)).toMatchObject({ tools: [], changes: [], oauthRequired: true });
  });

  it("com segredo ou token, o mesmo 401 continua falha: a credencial foi recusada", async () => {
    expect(await failure(refusing(401, BEARER), "Bearer tok-velho")).toEqual([502, "mcp_http_error"]);
  });

  it("401 sem desafio Bearer, e outro status, continuam falha", async () => {
    expect(await failure(refusing(401))).toEqual([502, "mcp_http_error"]);
    expect(await failure(refusing(401, 'Basic realm="mcp"'))).toEqual([502, "mcp_http_error"]);
    expect(await failure(refusing(403, BEARER))).toEqual([502, "mcp_http_error"]);
  });

  it("a busca comum não leva a marca", () => {
    expect(refreshView(plain, { tools: [], omitted: 0, incomplete: false })).not.toHaveProperty("oauthRequired");
  });
});
