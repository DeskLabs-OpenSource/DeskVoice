// Os servidores MCP na ligação e no teste do agente (Vapi · item 8 · fatia 8a3, seção 5.4 de
// docs/specs/2026-11-22-ferramentas-de-fora-mcp.md): o `mcp.servers` da organização da ligação é lido
// pelo `OrgQuery` dela uma vez por trecho (a abertura e a passagem), e nunca por chamada de
// ferramenta nem guardado de uma ligação para outra. A leitura que falha abre o trecho só com as
// ferramentas da pasta. O teste do agente recebe as mesmas ferramentas MCP que a ligação.
import { encryptSecret, withOrg, withSystem } from "@deskvoice/core";
import { loadMcpServers, MCP_SERVERS_KEY, mcpToolFingerprint, type McpToolSnapshot } from "@deskvoice/tools";
import type * as ToolsModule from "@deskvoice/tools";
import type { VoiceEngine, VoiceSessionConfig } from "@deskvoice/voice-engine";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDbs } from "../../../packages/core/test/helpers";
import { putSetting } from "../../../packages/tools/test/helpers";
import { tool } from "../../../packages/tools/test/mcp-server";
import { startAgentTest } from "./agent-test";
import { startCallSession } from "./call-session";
import { createAgent, createCall, createOrganization, eventsOf, kindsOf, manualEngine, manualTransport, secretKey, sessionHarness, setHandoffTargets, type SessionHarness } from "./testing/db";
import { waitFor } from "./testing/helpers";

// O espião conta as leituras e guarda de que organização era o `OrgQuery` de cada uma.
vi.mock("@deskvoice/tools", async (importOriginal) => {
  const actual = await importOriginal<typeof ToolsModule>();
  return { ...actual, loadMcpServers: vi.fn(actual.loadMcpServers) };
});
const reads = vi.mocked(loadMcpServers);
const readsOf = (organizationId: string): number => reads.mock.calls.filter(([q]) => q.organizationId === organizationId).length;

const { app, owner } = openTestDbs();
let harness: SessionHarness | undefined;

beforeEach(() => {
  reads.mockClear();
});
afterEach(async () => {
  await harness?.approvals.close();
  harness = undefined;
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

const snapshot = (name: string, extra: Partial<McpToolSnapshot> = {}): McpToolSnapshot => {
  const base = tool(name);
  return { name, description: base.description, inputSchema: base.inputSchema, fingerprint: mcpToolFingerprint(base), allowed: true, writes: false, needsApproval: false, supported: true, ...extra };
};

/**
 * Um servidor gravado como a tela grava, com o segredo cifrado. O endereço é um que a guarda da
 * `safeFetch` recusa antes de conectar: a chamada da ferramenta volta logo, sem rede.
 */
const stored = (slug: string, tools: McpToolSnapshot[]) => ({
  slug,
  label: `Servidor ${slug}`,
  url: "http://169.254.169.254/mcp",
  secret: encryptSecret(`Bearer ${slug}`, secretKey),
  fetchedAt: "2030-05-10T12:00:00.000Z",
  tools,
});

const toolNames = (config: VoiceSessionConfig | undefined): string[] => (config?.tools ?? []).map((spec) => spec.name);
const toolResults = async (callId: string) => (await eventsOf(app, callId)).filter((event) => event.kind === "tool_result").map((event) => event.payload);

/** Uma ligação recebida pelo telefone, até o atendimento; devolve o que encerrar. */
async function answered(h: SessionHarness, organizationId: string, agentId: string) {
  const callId = await createCall(app, organizationId, agentId, h.clock.now(), "inbound");
  const transport = manualTransport();
  const session = startCallSession(h.deps, { organizationId, callId, agentId, transport });
  await waitFor(async () => (await kindsOf(app, callId)).includes("call_answered"), "the call to be answered");
  return {
    callId,
    async hangUp() {
      transport.callerHangup();
      return session.done;
    },
  };
}

describe("o mcp.servers na ligação", () => {
  it("é lido uma vez por trecho: a abertura e a passagem leem, e as chamadas de ferramenta não", async () => {
    const organizationId = await createOrganization(app, "mcp uma leitura por trecho");
    const first = manualEngine({ id: "first", keyless: true });
    const second = manualEngine({ id: "second", keyless: true });
    const reception = await createAgent(app, organizationId, { name: "Recepção", engine: "first", tools: ["aaa__consultar"] });
    const scheduling = await createAgent(app, organizationId, { name: "Agendamento", engine: "second", tools: ["aaa__consultar"] });
    await setHandoffTargets(app, reception, [scheduling]);
    await putSetting(app, organizationId, MCP_SERVERS_KEY, [stored("aaa", [snapshot("consultar")])]);
    harness = await sessionHarness(app, [first.engine, second.engine]);

    const call = await answered(harness, organizationId, reception);
    expect(toolNames(first.configs[0])).toContain("aaa__consultar");
    expect(readsOf(organizationId)).toBe(1);

    // Duas chamadas da ferramenta MCP no primeiro trecho: nenhuma lê de novo.
    first.emit("toolCall", { id: "t1", name: "aaa__consultar", args: { pedido: "1" } });
    first.emit("toolCall", { id: "t2", name: "aaa__consultar", args: { pedido: "2" } });
    await waitFor(async () => (await toolResults(call.callId)).length === 2, "the two MCP tool results");
    expect(readsOf(organizationId)).toBe(1);

    // A passagem abre o segundo trecho, que lê de novo.
    first.emit("toolCall", { id: "t3", name: "transfer_to_agent", args: { agent: "Agendamento", reason: "agenda", summary: "Quer marcar." } });
    await waitFor(async () => (await kindsOf(app, call.callId)).includes("agent_handoff"), "the handoff");
    expect(toolNames(second.configs[0])).toContain("aaa__consultar");
    expect(readsOf(organizationId)).toBe(2);

    second.emit("toolCall", { id: "t4", name: "aaa__consultar", args: { pedido: "3" } });
    await waitFor(async () => (await toolResults(call.callId)).length === 4, "the MCP tool result in the second leg");
    await call.hangUp();
    expect(readsOf(organizationId)).toBe(2);
    // As chamadas chegaram ao `runTool` da ferramenta MCP (a guarda recusou o destino, sem rede).
    expect((await toolResults(call.callId)).filter((result) => result.name === "aaa__consultar")).toHaveLength(3);
  });

  it("com duas organizações, a ligação de cada uma só oferece as ferramentas do servidor dela", async () => {
    const engine = manualEngine({ id: "manual", keyless: true });
    // Os dois agentes marcam os dois nomes: só o servidor da organização da ligação decide o que vai.
    const marked = ["end_call", "aaa__consultar", "bbb__consultar"];
    const orgA = await createOrganization(app, "mcp organização A");
    const orgB = await createOrganization(app, "mcp organização B");
    const agentA = await createAgent(app, orgA, { name: "Lia", engine: "manual", tools: marked });
    const agentB = await createAgent(app, orgB, { name: "Lia", engine: "manual", tools: marked });
    await putSetting(app, orgA, MCP_SERVERS_KEY, [stored("aaa", [snapshot("consultar")])]);
    await putSetting(app, orgB, MCP_SERVERS_KEY, [stored("bbb", [snapshot("consultar")])]);
    harness = await sessionHarness(app, [engine.engine]);

    await (await answered(harness, orgA, agentA)).hangUp();
    await (await answered(harness, orgB, agentB)).hangUp();
    await (await answered(harness, orgA, agentA)).hangUp();
    expect(engine.configs.map(toolNames)).toEqual([
      ["end_call", "aaa__consultar"],
      ["end_call", "bbb__consultar"],
      ["end_call", "aaa__consultar"],
    ]);
    // Cada leitura foi pelo `OrgQuery` da ligação: duas da A e uma da B, nenhuma de outra organização.
    expect(reads.mock.calls.map(([q]) => q.organizationId)).toEqual([orgA, orgB, orgA]);
  });

  it("a ferramenta que o operador desmarca no servidor some já na ligação seguinte", async () => {
    const engine = manualEngine({ id: "manual", keyless: true });
    const organizationId = await createOrganization(app, "mcp desmarcada");
    const agentId = await createAgent(app, organizationId, { name: "Lia", engine: "manual", tools: ["end_call", "aaa__consultar"] });
    await putSetting(app, organizationId, MCP_SERVERS_KEY, [stored("aaa", [snapshot("consultar")])]);
    harness = await sessionHarness(app, [engine.engine]);

    await (await answered(harness, organizationId, agentId)).hangUp();
    await withSystem(app, (q) =>
      q.exec("update settings set value = $3 where organization_id = $1 and key = $2", [organizationId, MCP_SERVERS_KEY, JSON.stringify([stored("aaa", [snapshot("consultar", { allowed: false })])])]),
    );
    await (await answered(harness, organizationId, agentId)).hangUp();
    expect(engine.configs.map(toolNames)).toEqual([["end_call", "aaa__consultar"], ["end_call"]]);
  });

  it("a leitura que falha: o trecho abre só com as ferramentas da pasta, e o erro vai ao log", async () => {
    const engine = manualEngine({ id: "manual", keyless: true });
    const organizationId = await createOrganization(app, "mcp leitura falha");
    const agentId = await createAgent(app, organizationId, { name: "Lia", engine: "manual", tools: ["end_call", "aaa__consultar"] });
    // Gravada fora da forma (slug que a tela recusa): o `loadMcpServers` lança.
    await putSetting(app, organizationId, MCP_SERVERS_KEY, [{ ...stored("aaa", [snapshot("consultar")]), slug: "AAA" }]);
    harness = await sessionHarness(app, [engine.engine]);

    const call = await answered(harness, organizationId, agentId);
    expect(toolNames(engine.configs[0])).toEqual(["end_call"]);
    expect(harness.logs).toContainEqual({
      level: "error",
      message: "could not read the MCP servers; the session opens without MCP tools",
      fields: expect.objectContaining({ error: expect.stringMatching(/mcp\.servers is malformed/) }),
    });
    expect(await call.hangUp()).toMatchObject({ status: "completed", endReason: "caller_hangup" });
  });
});

describe("o mcp.servers no teste do agente", () => {
  it("o teste recebe as mesmas ferramentas MCP que a ligação, lidas pelo mesmo caminho", async () => {
    const organizationId = await createOrganization(app, "mcp teste do agente");
    const agentId = await createAgent(app, organizationId, { name: "Lia", engine: "manual", tools: ["end_call", "aaa__consultar", "aaa__fora"] });
    await putSetting(app, organizationId, MCP_SERVERS_KEY, [stored("aaa", [snapshot("consultar"), snapshot("fora", { allowed: false })])]);
    const testRow = await withOrg(app, organizationId, (q) =>
      q.one<{ id: string }>("insert into agent_tests (organization_id, agent_id, name, turns) values ($1, $2, 'Teste', $3) returning id", [
        organizationId,
        agentId,
        JSON.stringify([{ user: "Oi.", expect: { tools: [], says: [] } }]),
      ]),
    );
    if (!testRow) throw new Error("test not created");

    const callEngine = manualEngine({ id: "manual", keyless: true });
    harness = await sessionHarness(app, [callEngine.engine]);
    await (await answered(harness, organizationId, agentId)).hangUp();

    // O motor do teste guarda a configuração e recusa logo depois, como na cerca da configuração igual.
    const manual = manualEngine({ id: "manual", keyless: true, connectError: "guardou a configuração" });
    const testEngine: VoiceEngine = { ...manual.engine, textMode: true };
    const started = await startAgentTest(
      { db: app, clock: harness.clock, engines: new Map([["manual", testEngine]]), tools: harness.deps.tools, secretKey, schedule: harness.timers.schedule },
      { organizationId, testId: testRow.id },
    );
    if (!("runId" in started)) throw new Error(`${started.code}: ${started.message}`);
    await started.done;

    expect(toolNames(callEngine.configs[0])).toEqual(["end_call", "aaa__consultar"]);
    expect(manual.configs[0]?.tools).toEqual(callEngine.configs[0]?.tools);
    expect(readsOf(organizationId)).toBe(2);
  });
});
