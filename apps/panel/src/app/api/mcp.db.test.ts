import { randomBytes } from "node:crypto";
import { hashToken, withOrg, withSystem } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../test/kit";
import { GET as get } from "./mcp/route";
import { POST as post } from "./mcp/route";
import { POST as createToken, GET as listTokens } from "./v1/mcp-server-tokens/route";
import { DELETE as revokeToken } from "./v1/mcp-server-tokens/[id]/route";

/**
 * O DeskVoice como servidor MCP, pela rota de verdade: token por organização, JSON-RPC e as três
 * ferramentas de leitura. O que este arquivo prova é o que o desenho promete — a ferramenta não vê a
 * organização vizinha, o token revogado não entra, e argumento ruim não vira erro de servidor.
 */
const panel = startPanel();
afterAll(() => panel.close());

/** Esquema da credencial montado em partes: o nome é dado, não texto que alguém possa trocar. */
const SCHEME = "Bea" + "rer";
const auth = (token: string): Record<string, string> => ({ authorization: `${SCHEME} ${token}` });

async function newToken(org: string, overrides: { name?: string; scopes?: string[]; revoked?: boolean } = {}): Promise<string> {
  const token = `dvm_${randomBytes(18).toString("base64url")}`;
  await withOrg(panel.app, org, (q) =>
    q.exec("insert into mcp_server_tokens (organization_id, name, token_hash, scopes, revoked_at) values ($1, $2, $3, $4, $5)", [
      org,
      overrides.name ?? "Sistema de fora",
      hashToken(token),
      overrides.scopes ?? ["read"],
      overrides.revoked === true ? panel.clock.at : null,
    ]),
  );
  return token;
}

interface Scene {
  org: string;
  agent: string;
  callId: string;
  token: string;
}

/** Uma organização com um agente, uma ligação com um evento e um token válido. */
async function scene(label: string): Promise<Scene> {
  const org = await createOrganization(panel.app, `MCP ${label}`);
  const agent = await withOrg(panel.app, org, async (q) => {
    const row = await q.one<{ id: string }>("insert into agents (organization_id, name, engine, language) values ($1, $2, 'fake', 'pt-BR') returning id", [
      org,
      `Agente ${label}`,
    ]);
    if (row === null) throw new Error("agente não inserido");
    return row.id;
  });
  const callId = await withOrg(panel.app, org, async (q) => {
    const row = await q.one<{ id: string }>(
      `insert into calls (organization_id, agent_id, direction, channel, status, from_e164, to_e164, started_at, answered_at, ended_at, cost_cents, summary)
       values ($1, $2, 'inbound', 'phone', 'completed', '+5541999990000', '+5541988880000', $3, $3, $3, 42, $4) returning id`,
      [org, agent, panel.clock.at, `resumo de ${label}`],
    );
    if (row === null) throw new Error("ligação não inserida");
    await q.exec("insert into call_events (organization_id, call_id, at, kind, payload) values ($1, $2, $3, 'call_started', '{}'::jsonb)", [org, row.id, panel.clock.at]);
    return row.id;
  });
  return { org, agent, callId, token: await newToken(org) };
}

type Answer = { status: number; json: { result?: unknown; error?: { code: number; message: string } } | null };

async function rpc(token: string | undefined, body: unknown): Promise<Answer> {
  const result = await call(post, { method: "POST", body, headers: token === undefined ? {} : auth(token) });
  return { status: result.status, json: result.text === "" ? null : (JSON.parse(result.text) as Answer["json"]) };
}

const toolCall = (name: string, args: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id: 7,
  method: "tools/call",
  params: { name, arguments: args },
});

const payloadOf = (answer: Answer): unknown => {
  const result = answer.json?.result as { content?: Array<{ text?: string }> } | undefined;
  const text = result?.content?.[0]?.text;
  if (text === undefined) throw new Error(`resposta sem content: ${JSON.stringify(answer.json)}`);
  return JSON.parse(text) as unknown;
};

describe("rota MCP: credencial", () => {
  it("sem token, token inventado e token revogado recebem a mesma recusa", async () => {
    const { org } = await scene("sem-entrada");
    const revoked = await newToken(org, { name: "revogado", revoked: true });
    for (const token of [undefined, "dvm_nao_existe_000000000000", revoked]) {
      const answer = await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
      expect(answer.status).toBe(401);
      expect(answer.json?.error?.code).toBe(-32001);
    }
  });

  it("organização suspensa recusa o token em todo método, sem carimbar o uso, e a reativação o devolve", async () => {
    const { org, token } = await scene("suspensa");
    const suspend = (at: Date | null) => withSystem(panel.app, (q) => q.exec("update organizations set suspended_at = $2 where id = $1", [org, at]));
    const lastUsed = async () => (await withOrg(panel.app, org, (q) => q.one<{ last_used_at: Date | null }>("select last_used_at from mcp_server_tokens")))?.last_used_at ?? null;
    await suspend(panel.clock.at);
    for (const body of [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      toolCall("listar_ligacoes"),
    ]) {
      const answer = await rpc(token, body);
      expect(answer.status).toBe(409);
      expect(answer.json?.error).toMatchObject({ code: -32002, data: { code: "organization_suspended" } });
      expect(answer.json?.result).toBeUndefined();
    }
    expect(await lastUsed()).toBeNull();

    await suspend(null);
    const back = await rpc(token, toolCall("listar_ligacoes"));
    expect(back.status).toBe(200);
    expect(payloadOf(back) as unknown[]).toHaveLength(1);
    expect(await lastUsed()).not.toBeNull();
  });

  it("o uso do token deixa carimbo, sem mudar a resposta", async () => {
    const { org, token } = await scene("carimbo");
    const before = await withOrg(panel.app, org, (q) => q.one<{ last_used_at: Date | null }>("select last_used_at from mcp_server_tokens"));
    expect(before?.last_used_at).toBeNull();
    expect((await rpc(token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);
    const after = await withOrg(panel.app, org, (q) => q.one<{ last_used_at: Date | null }>("select last_used_at from mcp_server_tokens"));
    expect(after?.last_used_at).not.toBeNull();
  });
});

describe("rota MCP: o escopo do token", () => {
  it("token sem o escopo da ferramenta não a vê nem a chama, e a recusa não lê nada nem deixa rastro de leitura", async () => {
    const { org, callId } = await scene("escopo");
    for (const scopes of [[], ["write"], ["READ"]]) {
      const token = await newToken(org, { scopes });
      const list = (await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json?.result as { tools: unknown[] };
      expect(list.tools).toEqual([]);
      for (const body of [toolCall("listar_ligacoes"), toolCall("ler_ligacao", { id: callId }), toolCall("listar_agentes")]) {
        const answer = await rpc(token, body);
        expect(answer.json?.error).toMatchObject({ code: -32003, data: { code: "insufficient_scope", scope: "read" } });
        expect(answer.json?.result).toBeUndefined();
      }
      // Ferramenta que não existe continua sendo argumento ruim, e não falta de escopo.
      expect((await rpc(token, toolCall("ligar"))).json?.error?.code).toBe(-32602);
    }
    const trail = await withOrg(panel.app, org, (q) => q.many("select 1 from organization_events where kind = 'mcp_tool_called'"));
    expect(trail).toEqual([]);
  });

  it("o token que já existia, com o escopo de fábrica do banco, segue lendo tudo", async () => {
    const { org } = await scene("escopo-antigo");
    const token = `dvm_${randomBytes(18).toString("base64url")}`;
    await withOrg(panel.app, org, (q) => q.exec("insert into mcp_server_tokens (organization_id, name, token_hash) values ($1, 'antigo', $2)", [org, hashToken(token)]));
    const list = (await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json?.result as { tools: object[] };
    expect(list.tools).toHaveLength(3);
    // O escopo é regra nossa: não faz parte do formato de ferramenta do protocolo.
    for (const tool of list.tools) expect(tool).not.toHaveProperty("scope");
    expect(payloadOf(await rpc(token, toolCall("listar_ligacoes"))) as unknown[]).toHaveLength(1);
  });
});

describe("rota MCP: o protocolo", () => {
  it("initialize devolve versão, capacidades e o nome do serviço", async () => {
    const { token } = await scene("initialize");
    const answer = await rpc(token, { jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const result = answer.json?.result as { protocolVersion: string; capabilities: { tools: unknown }; serverInfo: { name: string } };
    expect(answer.status).toBe(200);
    expect(result.protocolVersion).toBe("2025-06-18");
    expect(result.capabilities.tools).toBeDefined();
    expect(result.serverInfo.name).toBe("deskvoice");
  });

  it("tools/list anuncia as três ferramentas, todas com esquema fechado", async () => {
    const { token } = await scene("tools-list");
    const result = (await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json?.result as {
      tools: Array<{ name: string; inputSchema: { additionalProperties?: boolean } }>;
    };
    expect(result.tools.map((tool) => tool.name).sort()).toEqual(["ler_ligacao", "listar_agentes", "listar_ligacoes"]);
    for (const tool of result.tools) expect(tool.inputSchema.additionalProperties).toBe(false);
  });

  it("notificação não tem corpo, método desconhecido e corpo que não é JSON têm código próprio", async () => {
    const { token } = await scene("protocolo");
    const notification = await post(
      new Request("https://panel.test/api/mcp", {
        method: "POST",
        headers: { ...auth(token), "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
    );
    expect(notification.status).toBe(202);
    expect(await notification.text()).toBe("");

    const unknown = await rpc(token, { jsonrpc: "2.0", id: 2, method: "resources/list" });
    expect(unknown.json?.error?.code).toBe(-32601);

    const broken = await post(new Request("https://panel.test/api/mcp", { method: "POST", headers: { ...auth(token), "content-type": "application/json" }, body: "{nao é json" }));
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as { error: { code: number } }).error.code).toBe(-32700);

    const notAllowed = await get();
    expect(notAllowed.status).toBe(405);
    expect(notAllowed.headers.get("allow")).toBe("POST");
  });
});

describe("rota MCP: as ferramentas não atravessam a organização", () => {
  it("listar_ligacoes devolve só a ligação da dona do token", async () => {
    const a = await scene("loja-a");
    const b = await scene("loja-b");
    const listed = payloadOf(await rpc(a.token, toolCall("listar_ligacoes"))) as Array<{ id: string; summary: string; agent_name: string }>;
    expect(listed.map((row) => row.id)).toEqual([a.callId]);
    expect(listed[0]?.summary).toBe("resumo de loja-a");
    expect(listed[0]?.agent_name).toBe("Agente loja-a");
    // a vizinha continua com a dela, intacta
    expect((payloadOf(await rpc(b.token, toolCall("listar_ligacoes"))) as Array<{ id: string }>).map((row) => row.id)).toEqual([b.callId]);
  });

  it("ler_ligacao de outra organização responde 'não encontrada', sem vazar nem o id", async () => {
    const a = await scene("leitura-a");
    const b = await scene("leitura-b");
    const próprio = payloadOf(await rpc(a.token, toolCall("ler_ligacao", { id: a.callId }))) as { encontrada: boolean; eventos: unknown[] };
    expect(próprio.encontrada).toBe(true);
    expect(próprio.eventos).toHaveLength(1);

    const alheio = payloadOf(await rpc(a.token, toolCall("ler_ligacao", { id: b.callId }))) as { encontrada: boolean; ligacao: unknown; eventos: unknown[] };
    expect(alheio).toEqual({ encontrada: false, ligacao: null, eventos: [] });
  });

  it("listar_agentes esconde o agente da organização vizinha", async () => {
    const a = await scene("agentes-a");
    const b = await scene("agentes-b");
    const names = (payloadOf(await rpc(a.token, toolCall("listar_agentes"))) as Array<{ name: string }>).map((row) => row.name);
    expect(names).toEqual(["Agente agentes-a"]);
    expect(names).not.toContain("Agente agentes-b");
    expect(b.agent).not.toBe(a.agent);
  });

  it("respeita o limite pedido e o teto da ferramenta", async () => {
    const a = await scene("limite");
    await withOrg(panel.app, a.org, (q) =>
      q.exec(
        `insert into calls (organization_id, agent_id, direction, channel, status, started_at) values ($1, $2, 'outbound', 'phone', 'completed', $3)`,
        [a.org, a.agent, panel.clock.at],
      ),
    );
    expect(payloadOf(await rpc(a.token, toolCall("listar_ligacoes", { limite: 1 }))) as unknown[]).toHaveLength(1);
    const acima = (await rpc(a.token, toolCall("listar_ligacoes", { limite: 5000 }))) as Answer;
    expect(acima.json?.error).toBeUndefined();
    expect((payloadOf(acima) as unknown[]).length).toBe(2);
  });
});

describe("rota MCP: rastro de leitura", () => {
  const readsOf = (org: string) =>
    withOrg(panel.app, org, (q) => q.many<{ payload: Record<string, unknown> }>("select payload from organization_events where kind = 'mcp_tool_called' order by at, id"));
  const tokenIdOf = async (org: string) => (await withOrg(panel.app, org, (q) => q.one<{ id: string }>("select id from mcp_server_tokens")))?.id;

  it("cada tools/call atendido grava o token, a ferramenta e, em ler_ligacao, a ligação; tools/list e argumento recusado não gravam", async () => {
    const { org, token, callId } = await scene("rastro");
    const tokenId = await tokenIdOf(org);
    expect((await rpc(token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(200);
    expect((await rpc(token, toolCall("ler_ligacao", { id: "não-é-uuid" }))).json?.error?.code).toBe(-32602);
    expect(await readsOf(org)).toEqual([]);

    payloadOf(await rpc(token, toolCall("listar_ligacoes")));
    payloadOf(await rpc(token, toolCall("ler_ligacao", { id: callId })));
    expect((await readsOf(org)).map((event) => event.payload)).toEqual([
      { tokenId, tool: "listar_ligacoes" },
      { tokenId, tool: "ler_ligacao", callId },
    ]);
  });
});

describe("rota MCP: argumento ruim não vira erro de servidor", () => {
  it("recusa com -32602 o que não é do contrato", async () => {
    const { token, callId } = await scene("argumentos");
    const cases: Array<[string, Record<string, unknown>]> = [
      ["ler_ligacao", { id: "não-é-uuid" }],
      ["ler_ligacao", {}],
      ["listar_ligacoes", { limite: 0 }],
      ["listar_ligacoes", { desde: "ontem" }],
      ["ferramenta_que_nao_existe", { id: callId }],
    ];
    for (const [name, args] of cases) {
      const answer = await rpc(token, toolCall(name, args));
      expect(answer.status).toBe(200);
      expect(answer.json?.error?.code).toBe(-32602);
    }
  });
});

describe("rota MCP: o token nasce e morre pelo painel", () => {
  it("o administrador cria, o valor aparece uma vez e já serve na hora", async () => {
    const org = await createOrganization(panel.app, "MCP emissao");
    const admin = await createUser(panel.app, org, "admin");
    const created = await call(createToken, { method: "POST", cookie: admin.cookie, body: { name: "ERP da loja" } });
    expect(created.ok).toBe(true);
    const token = (created.data as { token: string; name: string; scopes: string[] });
    expect(token.token.startsWith("dvm_")).toBe(true);
    expect(token.name).toBe("ERP da loja");
    expect(token.scopes).toEqual(["read"]);

    // o token recém-criado funciona no endpoint de máquina, sem cookie nenhum
    const answer = await rpc(token.token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(answer.status).toBe(200);
    expect((answer.json?.result as { tools: unknown[] }).tools).toHaveLength(3);
  });

  it("a listagem não devolve o valor em claro, e o papel de operador não emite token", async () => {
    const org = await createOrganization(panel.app, "MCP listagem");
    const admin = await createUser(panel.app, org, "admin");
    const operator = await createUser(panel.app, org, "operator");
    await call(createToken, { method: "POST", cookie: admin.cookie, body: { name: "primeiro" } });

    const listed = await call(listTokens, { method: "GET", cookie: admin.cookie });
    const { endpoint, tokens: rows } = listed.data as { endpoint: string; tokens: Array<Record<string, unknown>> };
    expect(endpoint.endsWith("/mcp")).toBe(true);
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("dvm_");
    expect(rows[0]).toMatchObject({ name: "primeiro", revokedAt: null });

    const refused = await call(createToken, { method: "POST", cookie: operator.cookie, body: { name: "pelo operador" } });
    expect(refused.status).toBe(403);
  });

  it("revogar tira o token de circulação e revogar de novo responde 404", async () => {
    const org = await createOrganization(panel.app, "MCP revogacao");
    const admin = await createUser(panel.app, org, "admin");
    const created = (await call(createToken, { method: "POST", cookie: admin.cookie, body: { name: "vai morrer" } })).data as { id: string; token: string };
    expect((await rpc(created.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(200);

    const first = await call(revokeToken, { method: "DELETE", cookie: admin.cookie, params: { id: created.id } });
    expect(first.ok).toBe(true);
    expect((await rpc(created.token, { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(401);

    const again = await call(revokeToken, { method: "DELETE", cookie: admin.cookie, params: { id: created.id } });
    expect(again.status).toBe(404);
  });
});
