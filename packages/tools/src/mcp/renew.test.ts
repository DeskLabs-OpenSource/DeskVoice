// A renovação do token OAuth ligada ao uso (fatia 3 de 4 do PR #714), sem banco: a linha de `settings`
// mora num objeto, e a transação é uma fila. A trava e a gravação de verdade estão em `tool.db.test.ts`.
import { decryptSecret, encryptSecret, type OrgQuery } from "@deskvoice/core";
import { describe, expect, it } from "vitest";
import { fakeLookup, secretKey, t0 } from "../../test/helpers";
import { fakeMcp, tool } from "../../test/mcp-server";
import { runTool } from "../run-tool";
import type { ToolContext } from "../types";
import { mcpToolFingerprint } from "./client";
import { encryptOAuthTokens, loadMcpServers, McpTokenRenewalError, saveRenewedTokens, type McpOAuthTokens, type McpTokenStore } from "./servers";
import { mcpTools } from "./tool";

const TOKEN_ENDPOINT = "https://auth.example.com/token";
const MCP_URL = "https://mcp.example.com/mcp";
const ORG = "00000000-0000-4000-8000-000000000001";
const expired = new Date(t0.getTime() - 60_000).toISOString();

const oauthOf = (tokens: McpOAuthTokens) => ({
  issuer: "https://auth.example.com",
  authorizationEndpoint: "https://auth.example.com/authorize",
  tokenEndpoint: TOKEN_ENDPOINT,
  clientId: "cliente-1",
  resource: MCP_URL,
  scopes: [],
  tokens: encryptOAuthTokens(tokens, secretKey),
});

const storedServer = (tokens: McpOAuthTokens) => {
  const base = tool("consultar_pedido");
  return {
    slug: "erp",
    label: "ERP da loja",
    url: MCP_URL,
    oauth: oauthOf(tokens),
    fetchedAt: t0.toISOString(),
    tools: [{ name: base.name, description: base.description, inputSchema: base.inputSchema, fingerprint: mcpToolFingerprint(base), allowed: true, writes: false, needsApproval: false, supported: true }],
  };
};

/** A linha `mcp.servers` em memória, os eventos gravados e uma transação que roda uma de cada vez. */
function fakeDb(tokens: McpOAuthTokens) {
  const state = { value: [storedServer(tokens)] as unknown, updates: 0, events: [] as { kind: string; payload: Record<string, unknown> }[] };
  const q: OrgQuery = {
    organizationId: ORG,
    many: async () => [],
    one: (async (sql: string, params: unknown[] = []) => {
      if (sql.includes("from settings")) return state.value === null ? null : { value: state.value };
      if (sql.startsWith("insert into call_events")) {
        state.events.push({ kind: String(params[2]), payload: JSON.parse(String(params[3])) });
        return { id: String(state.events.length) };
      }
      if (sql.includes("count(*)")) return { count: "0" };
      throw new Error(`unexpected query: ${sql}`);
    }) as OrgQuery["one"],
    exec: async (sql: string, params: unknown[] = []) => {
      if (sql.includes("pg_advisory_xact_lock")) return 1;
      if (sql.startsWith("update settings")) {
        state.updates += 1;
        state.value = JSON.parse(String(params[2]));
        return 1;
      }
      throw new Error(`unexpected exec: ${sql}`);
    },
  };
  let tail: Promise<unknown> = Promise.resolve();
  const store: McpTokenStore = {
    secretKey,
    transaction: (fn) => {
      const result = tail.then(() => fn(q));
      tail = result.catch(() => undefined);
      return result;
    },
  };
  const saved = (): McpOAuthTokens => {
    const [server] = state.value as { oauth: { tokens: string } }[];
    return JSON.parse(decryptSecret(server?.oauth.tokens ?? "", secretKey)) as McpOAuthTokens;
  };
  return { state, q, store, saved };
}

type TokenReply = (form: URLSearchParams) => Response | Promise<Response>;

/** Um `fetch` só para o servidor de autorização e o MCP: cada pedido de token passa por `reply`. */
function network(reply: TokenReply) {
  const mcp = fakeMcp();
  const tokenForms: URLSearchParams[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    if (String(input) !== TOKEN_ENDPOINT) return mcp.fetch(input, init);
    const form = new URLSearchParams(String(init?.body));
    tokenForms.push(form);
    return reply(form);
  };
  return { mcp, tokenForms, net: { fetch, lookup: fakeLookup(), timeoutMs: 2000 } };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const contextOf = (q: OrgQuery): ToolContext => ({
  organizationId: ORG,
  callId: "00000000-0000-4000-8000-000000000002",
  agentId: "00000000-0000-4000-8000-000000000003",
  language: "pt-BR",
  q,
  clock: { now: () => t0 },
  telephony: { canTransfer: false, transfer: async () => undefined, hangup: async () => undefined, pauseRecording: async () => "not_recording" },
  say: () => undefined,
  waitForApproval: async () => {
    throw new Error("no approval in these tests");
  },
});

async function toolOf(db: ReturnType<typeof fakeDb>, net: ReturnType<typeof network>["net"], withStore = true) {
  const [server] = await loadMcpServers(db.q, secretKey);
  if (server === undefined) throw new Error("no server");
  const [only] = mcpTools(server, net, withStore ? db.store : undefined);
  if (only === undefined) throw new Error("no tool");
  return only;
}

const authorizations = (mcp: ReturnType<typeof fakeMcp>) => mcp.requests.map((request) => request.headers.authorization);

describe("renovação do token OAuth no uso da ferramenta MCP", () => {
  it("o token vencido é renovado antes do pedido, o novo vai no cabeçalho e é gravado cifrado", async () => {
    const db = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
    const { mcp, tokenForms, net } = network(() => json({ access_token: "token-novo", refresh_token: "refresh-R2", expires_in: 3600 }));
    const result = await (await toolOf(db, net)).run({ pedido: "1" }, contextOf(db.q));
    expect(result.ok).toBe(true);
    expect(tokenForms.map((form) => Object.fromEntries(form))).toEqual([{ grant_type: "refresh_token", refresh_token: "R1", client_id: "cliente-1", resource: MCP_URL }]);
    expect(authorizations(mcp)).toEqual(["Bearer token-novo", "Bearer token-novo", "Bearer token-novo"]);
    expect(db.saved()).toEqual({ accessToken: "token-novo", refreshToken: "refresh-R2", expiresAt: new Date(t0.getTime() + 3_600_000).toISOString() });
    // A linha guarda o token cifrado, nunca em claro. O hífen não existe no base64 da cifra, então o texto cifrado não casa por acaso.
    expect(JSON.stringify(db.state.value)).not.toMatch(/token-novo|refresh-R2/);
  });

  it("o token que ainda vale vai como está, sem pedido de renovação", async () => {
    const db = fakeDb({ accessToken: "vale", refreshToken: "R1", expiresAt: new Date(t0.getTime() + 3_600_000).toISOString() });
    const { mcp, tokenForms, net } = network(() => json({ access_token: "nunca" }));
    await (await toolOf(db, net)).run({ pedido: "1" }, contextOf(db.q));
    expect(tokenForms).toHaveLength(0);
    expect(authorizations(mcp)[0]).toBe("Bearer vale");
  });

  it("sem refresh_token na resposta, o antigo fica", async () => {
    const db = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
    const { net } = network(() => json({ access_token: "novo", expires_in: 60 }));
    await (await toolOf(db, net)).run({ pedido: "1" }, contextOf(db.q));
    expect(db.saved()).toMatchObject({ accessToken: "novo", refreshToken: "R1" });
  });

  it("refresh recusado: o Bearer vencido não sai, quem liga ouve a frase de falha e o motivo vai ao tool_result sem token", async () => {
    const db = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
    const { mcp, net } = network(() => json({ error: "invalid_grant", error_description: "R1 revogado" }, 400));
    const result = await runTool(await toolOf(db, net), { pedido: "1" }, contextOf(db.q));
    expect(mcp.requests).toHaveLength(0);
    expect(result).toEqual({ ok: false, message: expect.stringMatching(/^Não consegui concluir isso agora/) });
    const recorded = db.state.events.find((event) => event.kind === "tool_result")?.payload;
    expect(recorded?.error).toBe('the OAuth token of MCP server "erp" expired and could not be renewed: token refresh answered HTTP 400 (invalid_grant)');
    expect(JSON.stringify(db.state.events)).not.toMatch(/velho|R1/);
    expect(db.state.updates).toBe(0);
  });

  it("sem refresh_token guardado, ou sem onde gravar, o Bearer vencido também não sai", async () => {
    const without = fakeDb({ accessToken: "velho", expiresAt: expired });
    const first = network(() => json({ access_token: "nunca" }));
    await expect((await toolOf(without, first.net)).run({ pedido: "1" }, contextOf(without.q))).rejects.toThrow(McpTokenRenewalError);
    const noStore = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
    const second = network(() => json({ access_token: "nunca" }));
    await expect((await toolOf(noStore, second.net, false)).run({ pedido: "1" }, contextOf(noStore.q))).rejects.toThrow(McpTokenRenewalError);
    expect([...first.mcp.requests, ...second.mcp.requests, ...first.tokenForms, ...second.tokenForms]).toHaveLength(0);
  });

  it("a conexão que saiu da linha durante a ligação não é renovada: apagado, endereço mudado ou OAuth trocado por segredo", async () => {
    const changes: ((row: Record<string, unknown>) => unknown[])[] = [
      () => [],
      (row) => [{ ...row, url: "https://outro.example.com/mcp" }],
      (row) => {
        const { oauth: _gone, ...rest } = row;
        return [{ ...rest, secret: encryptSecret("Bearer digitado", secretKey) }];
      },
    ];
    for (const change of changes) {
      const db = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
      const { mcp, tokenForms, net } = network(() => json({ access_token: "nunca", refresh_token: "R2", expires_in: 3600 }));
      // A ferramenta foi montada na abertura do trecho; o operador muda a linha depois.
      const target = await toolOf(db, net);
      const [row] = db.state.value as Record<string, unknown>[];
      db.state.value = change(row ?? {});
      await expect(target.run({ pedido: "1" }, contextOf(db.q))).rejects.toThrow(McpTokenRenewalError);
      expect(tokenForms).toHaveLength(0);
      expect(mcp.requests).toHaveLength(0);
    }
  });

  it("chamadas em paralelo do mesmo servidor renovam uma vez só", async () => {
    const db = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
    const { mcp, tokenForms, net } = network(() => json({ access_token: "novo", refresh_token: "R2", expires_in: 3600 }));
    const target = await toolOf(db, net);
    await Promise.all([target.run({ pedido: "1" }, contextOf(db.q)), target.run({ pedido: "2" }, contextOf(db.q))]);
    expect(tokenForms).toHaveLength(1);
    expect(db.state.updates).toBe(1);
    expect(new Set(authorizations(mcp))).toEqual(new Set(["Bearer novo"]));
  });

  it("duas ligações renovando juntas: só a primeira grava, e a segunda não regrava por cima", async () => {
    const db = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
    let issued = 0;
    const { net } = network(() => {
      issued += 1;
      return json({ access_token: `novo-${issued}`, refresh_token: `R-${issued}`, expires_in: 3600 });
    });
    const [a, b] = [await toolOf(db, net), await toolOf(db, net)];
    await Promise.all([a.run({ pedido: "1" }, contextOf(db.q)), b.run({ pedido: "2" }, contextOf(db.q))]);
    expect(issued).toBe(2);
    expect(db.state.updates).toBe(1);
    const saved = db.saved();
    expect([{ accessToken: "novo-1", refreshToken: "R-1" }, { accessToken: "novo-2", refreshToken: "R-2" }]).toContainEqual({ accessToken: saved.accessToken, refreshToken: saved.refreshToken });
  });

  it("a ligação com o token velho na memória usa o que outra já renovou, sem renovar de novo", async () => {
    const db = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
    const { mcp, tokenForms, net } = network(() => json({ access_token: "novo", refresh_token: "R2", expires_in: 3600 }));
    const [first, late] = [await toolOf(db, net), await toolOf(db, net)];
    await first.run({ pedido: "1" }, contextOf(db.q));
    await late.run({ pedido: "2" }, contextOf(db.q));
    expect(tokenForms).toHaveLength(1);
    expect(authorizations(mcp).at(-1)).toBe("Bearer novo");
  });

  it("o refresh_token já trocado por outra ligação é recusado: vale o token que ela gravou", async () => {
    const db = fakeDb({ accessToken: "velho", refreshToken: "R1", expiresAt: expired });
    const { mcp, net } = network(async () => {
      // Outra ligação grava o token novo enquanto este pedido está fora, e o servidor recusa o R1.
      await db.store.transaction((q) => saveRenewedTokens(q, secretKey, { slug: "erp", url: MCP_URL }, { accessToken: "velho" }, { accessToken: "da-outra", refreshToken: "R2", expiresAt: new Date(t0.getTime() + 3_600_000).toISOString() }, t0));
      return json({ error: "invalid_grant" }, 400);
    });
    const result = await (await toolOf(db, net)).run({ pedido: "1" }, contextOf(db.q));
    expect(result.ok).toBe(true);
    expect(authorizations(mcp)[0]).toBe("Bearer da-outra");
    expect(db.saved()).toMatchObject({ accessToken: "da-outra", refreshToken: "R2" });
  });

  it("saveRenewedTokens não grava se o token guardado já não é o lido, ou se o endereço mudou", async () => {
    const db = fakeDb({ accessToken: "mais-novo", refreshToken: "R9" });
    const renewed = { accessToken: "atrasado", refreshToken: "R5" };
    expect(await db.store.transaction((q) => saveRenewedTokens(q, secretKey, { slug: "erp", url: MCP_URL }, { accessToken: "velho" }, renewed, t0))).toBe(false);
    expect(await db.store.transaction((q) => saveRenewedTokens(q, secretKey, { slug: "erp", url: "https://outro.example.com/mcp" }, { accessToken: "mais-novo" }, renewed, t0))).toBe(false);
    expect(db.state.updates).toBe(0);
    expect(db.saved()).toEqual({ accessToken: "mais-novo", refreshToken: "R9" });
  });
});
