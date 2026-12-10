import type { RegisteredMcpServer } from "@deskvoice/tools/mcp-servers";
import { describe, expect, it } from "vitest";
import { serverView } from "./mcp-servers";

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
