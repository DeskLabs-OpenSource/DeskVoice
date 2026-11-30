// As integrações que cada agente pode chamar (`agents.allowed_webhooks`): a API grava e devolve a
// lista, confere cada nome contra a central (`webhooks.allowed`) da própria organização, mantém a lista
// quando o pedido não a traz, e a central, ao perder um nome, tira esse nome da lista dos agentes da
// organização dela, e só dela. A migration que preenche a lista de quem já existia está em
// `packages/core/src/migrate.db.test.ts`.
import { withOrg } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { call, createOrganization, createUser, startPanel } from "../../../../../test/kit";
import { PUT as putSetting } from "../settings/[key]/route";
import { GET as readAgent, PATCH as patchAgent } from "./[id]/route";
import { GET as listAgents, POST as createAgent } from "./route";

const panel = startPanel();
afterAll(() => panel.close());

interface Agent {
  id: string;
  tools: string[];
  allowedWebhooks: string[];
}

const hook = (name: string, host: string) => ({ name, url: `https://${host}.example/${name}` });
const create = (cookie: string, body: object) => call(createAgent, { method: "POST", cookie, body: { name: "Recepção", engine: "simulated", ...body } });
const patch = (cookie: string, id: string, body: object) => call(patchAgent, { method: "PATCH", cookie, params: { id }, body });
const read = (cookie: string, id: string) => call(readAgent, { cookie, params: { id } });
const central = (cookie: string, value: unknown) => call(putSetting, { method: "PUT", cookie, params: { key: "webhooks.allowed" }, body: { value } });
/** O que está gravado, lido direto do banco, sem passar pela API. */
const stored = async (org: string, id: string): Promise<string[] | undefined> =>
  (await withOrg(panel.app, org, (q) => q.one<{ allowed_webhooks: string[] }>("select allowed_webhooks from agents where id = $1", [id])))?.allowed_webhooks;

async function organization(label: string, hooks: Array<{ name: string; url: string }>) {
  const org = await createOrganization(panel.app, label);
  const { cookie } = await createUser(panel.app, org, "owner");
  if (hooks.length > 0) expect((await central(cookie, hooks)).status).toBe(200);
  return { org, cookie };
}

describe("a lista de integrações do agente na API", () => {
  it("criar sem o campo grava a lista vazia, e o GET e a listagem devolvem a lista", async () => {
    const { org, cookie } = await organization("Sem campo", [hook("x", "a")]);
    const created = await create(cookie, { tools: ["call_webhook"] });
    expect(created.status).toBe(200);
    const agent = created.data as Agent;
    expect(agent.allowedWebhooks).toEqual([]);
    expect(await stored(org, agent.id)).toEqual([]);
    expect(((await read(cookie, agent.id)).data as Agent).allowedWebhooks).toEqual([]);

    const marked = await create(cookie, { name: "Vendas", tools: ["call_webhook"], allowedWebhooks: ["x"] });
    expect((marked.data as Agent).allowedWebhooks).toEqual(["x"]);
    const listed = (await call(listAgents, { cookie })).data as Agent[];
    expect(listed.map((row) => row.allowedWebhooks)).toEqual([[], ["x"]]);
  });

  it("atualizar sem o campo mantém a lista, e desmarcar a ferramenta também mantém", async () => {
    const { org, cookie } = await organization("Mantém", [hook("x", "a"), hook("y", "a")]);
    const agent = (await create(cookie, { tools: ["call_webhook"], allowedWebhooks: ["y", "x"] })).data as Agent;
    expect(agent.allowedWebhooks).toEqual(["y", "x"]);

    expect((await patch(cookie, agent.id, { instructions: "Atenda bem." })).status).toBe(200);
    expect(await stored(org, agent.id)).toEqual(["y", "x"]);

    const untooled = await patch(cookie, agent.id, { tools: [] });
    expect(untooled.status).toBe(200);
    expect((untooled.data as Agent).tools).toEqual([]);
    expect(await stored(org, agent.id)).toEqual(["y", "x"]);

    // Com o campo, grava o que veio, inclusive a lista vazia.
    expect(((await patch(cookie, agent.id, { allowedWebhooks: ["x"] })).data as Agent).allowedWebhooks).toEqual(["x"]);
    expect(((await patch(cookie, agent.id, { allowedWebhooks: [] })).data as Agent).allowedWebhooks).toEqual([]);
    expect(await stored(org, agent.id)).toEqual([]);
  });

  it("nome repetido, mais de 50, nome vazio e nome que a central não tem são recusados sem gravar, e a recusa não lista os nomes que existem", async () => {
    const { org, cookie } = await organization("Recusas", [hook("segredo-comercial", "a")]);
    const agent = (await create(cookie, { tools: ["call_webhook"], allowedWebhooks: ["segredo-comercial"] })).data as Agent;
    const many = Array.from({ length: 51 }, (_, index) => `h${index}`);

    for (const allowedWebhooks of [["segredo-comercial", "segredo-comercial"], many, [""], ["outro"], ["segredo-comercial", "outro"]]) {
      const refused = await patch(cookie, agent.id, { allowedWebhooks });
      expect(refused.status, JSON.stringify(allowedWebhooks).slice(0, 40)).toBe(400);
      expect(refused.code).toBe("validation_error");
      expect(refused.text).not.toContain("segredo-comercial");
      expect(await stored(org, agent.id)).toEqual(["segredo-comercial"]);
    }
    const createdWithUnknown = await create(cookie, { name: "Outro", allowedWebhooks: ["outro"] });
    expect(createdWithUnknown.status).toBe(400);
    expect(createdWithUnknown.code).toBe("validation_error");

    // Sem central gravada, nenhum nome passa.
    const bare = await organization("Sem central", []);
    expect((await create(bare.cookie, { allowedWebhooks: ["segredo-comercial"] })).status).toBe(400);
  });

  it("apagar uma integração da central a tira de todo agente da organização, e recriar o mesmo nome não a devolve", async () => {
    const { org, cookie } = await organization("Limpeza", [hook("x", "a"), hook("y", "a"), hook("z", "a")]);
    const first = (await create(cookie, { tools: ["call_webhook"], allowedWebhooks: ["x", "y", "z"] })).data as Agent;
    const second = (await create(cookie, { name: "Vendas", tools: [], allowedWebhooks: ["z", "x"] })).data as Agent;
    const third = (await create(cookie, { name: "Cobrança", tools: ["call_webhook"], allowedWebhooks: ["y"] })).data as Agent;

    expect((await central(cookie, [hook("y", "a"), hook("z", "a")])).status).toBe(200);
    expect(await stored(org, first.id)).toEqual(["y", "z"]);
    expect(await stored(org, second.id)).toEqual(["z"]);
    expect(await stored(org, third.id)).toEqual(["y"]);

    // Recriado (até no mesmo endereço), `x` continua fora de todos.
    expect((await central(cookie, [hook("y", "a"), hook("z", "a"), hook("x", "a")])).status).toBe(200);
    expect(await stored(org, first.id)).toEqual(["y", "z"]);
    expect(await stored(org, second.id)).toEqual(["z"]);

    // Renomear é sair e entrar: `y` vira `y2`, e ninguém fica com `y2` sozinho.
    expect((await central(cookie, [hook("y2", "a"), hook("z", "a"), hook("x", "a")])).status).toBe(200);
    expect(await stored(org, first.id)).toEqual(["z"]);
    expect(await stored(org, third.id)).toEqual([]);

    // Apagar a configuração inteira (`value: null`) tira todos os nomes.
    expect((await central(cookie, null)).status).toBe(200);
    expect(await stored(org, first.id)).toEqual([]);
    expect(await stored(org, second.id)).toEqual([]);
  });

  it("a recusa da central não mexe em lista nenhuma", async () => {
    const { org, cookie } = await organization("Central recusada", [hook("x", "a")]);
    const agent = (await create(cookie, { tools: ["call_webhook"], allowedWebhooks: ["x"] })).data as Agent;
    expect((await central(cookie, [{ name: "", url: "https://a.example/y" }])).status).toBe(400);
    expect(await stored(org, agent.id)).toEqual(["x"]);
  });
});

describe("isolamento entre organizações", () => {
  it("o nome que só existe na central da outra organização é recusado, a limpeza da outra não mexe aqui, e a sessão da outra não vê o agente", async () => {
    const a = await organization("Org A", [hook("x", "a"), hook("so-a", "a")]);
    const b = await organization("Org B", [hook("x", "b"), hook("so-b", "b")]);
    const agentA = (await create(a.cookie, { tools: ["call_webhook"], allowedWebhooks: ["x", "so-a"] })).data as Agent;
    const agentB = (await create(b.cookie, { tools: ["call_webhook"], allowedWebhooks: ["x", "so-b"] })).data as Agent;

    // (b) O nome da central de B não vale para o agente de A, nem ao criar.
    const refused = await patch(a.cookie, agentA.id, { allowedWebhooks: ["x", "so-b"] });
    expect(refused.status).toBe(400);
    expect(refused.code).toBe("validation_error");
    expect((await create(a.cookie, { name: "Outro", allowedWebhooks: ["so-b"] })).status).toBe(400);
    expect(await stored(a.org, agentA.id)).toEqual(["x", "so-a"]);

    // (c) B tira `x` da central dela: o agente de B perde `x`, o de A fica com o dele.
    expect((await central(b.cookie, [hook("so-b", "b")])).status).toBe(200);
    expect(await stored(b.org, agentB.id)).toEqual(["so-b"]);
    expect(await stored(a.org, agentA.id)).toEqual(["x", "so-a"]);
    // E B apagando a central inteira também não.
    expect((await central(b.cookie, null)).status).toBe(200);
    expect(await stored(a.org, agentA.id)).toEqual(["x", "so-a"]);

    // (e) A sessão de B não lê nem grava o agente de A: 404, como o que não existe.
    expect((await read(b.cookie, agentA.id)).status).toBe(404);
    expect((await patch(b.cookie, agentA.id, { allowedWebhooks: [] })).status).toBe(404);
    expect(await stored(a.org, agentA.id)).toEqual(["x", "so-a"]);
  });
});
