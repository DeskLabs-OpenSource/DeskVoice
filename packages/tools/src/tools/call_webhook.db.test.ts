import { createHash } from "node:crypto";
import { encryptSecret, withOrg, withSystem } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { openTestDbs } from "../../../core/test/helpers";
import { createFixture, eventsOf, fakeFetch, fakeLookup, putSetting, secretKey } from "../../test/helpers";
import { loadAllowedWebhooks, webhookTimeoutMs } from "../connectors/webhook";
import { UnsafeDestinationError } from "../net/safe-fetch";
import { MAX_CALL_WEBHOOK_PER_CALL, runTool } from "../run-tool";
import { createCallWebhook } from "./call_webhook";

const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const tool = (net: { fetch: typeof fetch }, lookup = fakeLookup()) => createCallWebhook({ fetch: net.fetch, lookup, secretKey: () => secretKey });

async function fixture(label: string) {
  const ctx = await createFixture(app, label);
  await putSetting(app, ctx.organizationId, "webhooks.allowed", [
    { name: "consultar_pedido", url: "https://erp.example.com/orders", token: encryptSecret("erp-token", secretKey) },
    { name: "abrir_chamado", url: "https://desk.example.com/tickets" },
    { name: "interno", url: "http://192.168.0.20/admin" },
    { name: "rebind", url: "https://rebind.example.com/x" },
  ]);
  await allow(ctx.agentId, ["consultar_pedido", "abrir_chamado", "interno", "rebind"]);
  return ctx;
}

/** Grava a lista de integrações que o agente pode chamar (`agents.allowed_webhooks`). */
async function allow(agentId: string, names: string[]): Promise<void> {
  await withSystem(app, (q) => q.exec("update agents set allowed_webhooks = $2 where id = $1", [agentId, names]));
}

describe("call_webhook", () => {
  it("chama a URL cadastrada pelo nome, com o token decifrado, e devolve a resposta", async () => {
    const ctx = await fixture("webhook ok");
    const net = fakeFetch(() => new Response('{"status":"enviado"}'));
    const result = await runTool(tool(net), { name: "consultar_pedido", payload: { pedido: "1234" } }, ctx);

    expect(result).toMatchObject({ ok: true, data: { status: 200, body: '{"status":"enviado"}', truncated: false } });
    expect(net.requests).toEqual([
      { url: "https://erp.example.com/orders", method: "POST", headers: { authorization: "Bearer erp-token", "content-type": "application/json", "idempotency-key": expect.stringMatching(/^[0-9a-f]{64}$/) }, body: { callId: ctx.callId, pedido: "1234" } },
    ]);
  });

  it("webhook sem token vai sem Authorization, e payload é opcional", async () => {
    const ctx = await fixture("webhook sem token");
    const net = fakeFetch();
    expect((await runTool(tool(net), { name: "abrir_chamado" }, ctx)).ok).toBe(true);
    expect(net.requests[0]?.headers).toEqual({ "content-type": "application/json", "idempotency-key": expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(net.requests[0]?.body).toEqual({ callId: ctx.callId });
  });

  it("nome não cadastrado não chama nada e diz só que o nome não existe, sem listar as cadastradas", async () => {
    const ctx = await fixture("webhook desconhecido");
    const net = fakeFetch();
    const result = await runTool(tool(net), { name: "https://evil.example.com/steal", payload: {} }, ctx);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/Não existe integração chamada "https:\/\/evil.example.com\/steal"/);
    for (const name of ["consultar_pedido", "abrir_chamado", "interno", "rebind"]) expect(result.message).not.toContain(name);
    expect(result.data).toBeUndefined();
    expect(net.requests).toEqual([]);
  });

  describe("só a integração da lista do agente", () => {
    const unknown = 'Não existe integração chamada "abrir_chamado", e nada foi chamado. Não tente outro nome por conta própria.';

    it("na lista: chama; fora da lista: a mesma resposta do nome que não existe, nada sai, e só o evento diz por quê", async () => {
      const ctx = await fixture("webhook fora da lista");
      await allow(ctx.agentId, ["consultar_pedido"]);
      const net = fakeFetch(() => new Response("{}"));

      expect((await runTool(tool(net), { name: "consultar_pedido" }, ctx)).ok).toBe(true);
      expect(net.requests).toHaveLength(1);

      const outside = await runTool(tool(net), { name: "abrir_chamado", payload: { assunto: "x" } }, ctx);
      expect(outside).toEqual({ ok: false, noEffect: true, message: unknown });
      expect(net.requests).toHaveLength(1);
      const outsideEvent = (await eventsOf(app, ctx.callId)).at(-1);
      expect(outsideEvent?.payload).toMatchObject({ name: "call_webhook", ok: false, reason: "not_allowed_for_agent", message: unknown });
      expect(outsideEvent?.payload.spent).toBeUndefined();

      // O nome que não existe na central: a mesma frase, letra por letra, com outro motivo no evento.
      await withSystem(app, (q) => q.exec("delete from settings where organization_id = $1 and key = 'webhooks.allowed'", [ctx.organizationId]));
      const missing = await runTool(tool(net), { name: "abrir_chamado", payload: { assunto: "x" } }, ctx);
      expect(missing).toEqual(outside);
      expect((await eventsOf(app, ctx.callId)).at(-1)?.payload).toMatchObject({ reason: "unknown_name", message: unknown });
      expect(net.requests).toHaveLength(1);
    });

    it("agente com a lista vazia não chama nada, nem a integração cadastrada", async () => {
      const ctx = await fixture("webhook lista vazia");
      await allow(ctx.agentId, []);
      const net = fakeFetch();
      expect(await runTool(tool(net), { name: "abrir_chamado" }, ctx)).toEqual({ ok: false, noEffect: true, message: unknown });
      expect(net.requests).toEqual([]);
    });

    it("vale a lista do agente do trecho, não a de outro agente da organização", async () => {
      const ctx = await fixture("webhook trecho");
      await allow(ctx.agentId, []);
      const other = await withSystem(app, (q) =>
        q.one<{ id: string }>("insert into agents (organization_id, name, engine, allowed_webhooks) values ($1, 'Outro', 'simulated', '{abrir_chamado}') returning id", [ctx.organizationId]),
      );
      const net = fakeFetch(() => new Response("{}"));
      expect((await runTool(tool(net), { name: "abrir_chamado" }, ctx)).ok).toBe(false);
      expect((await runTool(tool(net), { name: "abrir_chamado" }, { ...ctx, agentId: other!.id })).ok).toBe(true);
      expect(net.requests).toHaveLength(1);
    });

    it("T2(d) entre organizações: o agente de B sem `x` na lista chama `x` e nada sai, nem para a URL de A nem para a de B", async () => {
      const a = await createFixture(app, "webhook org A");
      const b = await createFixture(app, "webhook org B");
      await putSetting(app, a.organizationId, "webhooks.allowed", [{ name: "x", url: "https://a.example.com/x" }]);
      await putSetting(app, b.organizationId, "webhooks.allowed", [{ name: "x", url: "https://b.example.com/x" }]);
      await allow(a.agentId, ["x"]);
      await allow(b.agentId, []);
      const net = fakeFetch(() => new Response("{}"));

      expect(await runTool(tool(net), { name: "x" }, b)).toMatchObject({ ok: false, noEffect: true });
      expect(net.requests).toEqual([]);
      // O agente de A, com `x` na lista, ainda chama a URL de A, e só ela.
      expect((await runTool(tool(net), { name: "x" }, a)).ok).toBe(true);
      expect(net.requests.map((request) => request.url)).toEqual(["https://a.example.com/x"]);
      // A sessão de B não alcança a lista do agente de A: com o id dele, nada sai.
      expect(await runTool(tool(net), { name: "x" }, { ...b, agentId: a.agentId })).toMatchObject({ ok: false, noEffect: true });
      expect(net.requests).toHaveLength(1);
    });
  });

  it("a descrição da ferramenta não promete a lista das integrações", () => {
    expect(tool(fakeFetch()).description).not.toMatch(/lista/);
  });

  it("o callId do corpo é sempre o da ligação: o do payload não o troca", async () => {
    const ctx = await fixture("webhook callId");
    const net = fakeFetch();
    expect((await runTool(tool(net), { name: "abrir_chamado", payload: { callId: "outra-ligacao", pedido: "1" } }, ctx)).ok).toBe(true);
    expect(net.requests[0]?.body).toEqual({ callId: ctx.callId, pedido: "1" });
  });

  it("o modelo não consegue informar URL: campo fora do contrato é ignorado e vale a URL cadastrada", async () => {
    const ctx = await fixture("webhook url");
    const net = fakeFetch();
    await runTool(tool(net), { name: "consultar_pedido", url: "https://evil.example.com" }, ctx);
    expect(net.requests.map((request) => request.url)).toEqual(["https://erp.example.com/orders"]);
  });

  it("recusa destino cadastrado que é interno ou que resolve para IP interno", async () => {
    const ctx = await fixture("webhook interno");
    const net = fakeFetch();
    const lookup = fakeLookup({ "rebind.example.com": ["169.254.169.254"] });
    for (const name of ["interno", "rebind"]) {
      const result = await runTool(tool(net, lookup), { name }, ctx);
      expect(result).toEqual({ ok: false, message: expect.stringMatching(/^Não consegui concluir/) });
      expect((await eventsOf(app, ctx.callId)).at(-1)?.payload.error).toMatch(/non-public address/);
    }
    expect(net.requests).toEqual([]);
  });

  it("destino recusado pela guarda depois de o prazo esgotar segue recusado, sem desfecho desconhecido", async () => {
    const ctx = await fixture("webhook recusado tarde");
    let calls = 0;
    // Como o undici faz quando o `guardedLookup` recusa na conexão: embrulha em "fetch failed".
    // A recusa chega só depois do prazo, com o sinal já abortado.
    const lateRefusal: typeof fetch = async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      throw new TypeError("fetch failed", { cause: new UnsafeDestinationError("rebind.example.com resolves to non-public address 169.254.169.254") });
    };
    const result = await runTool(createCallWebhook({ fetch: lateRefusal, lookup: fakeLookup(), timeoutMs: 5, secretKey: () => secretKey }), { name: "rebind" }, ctx);

    expect(result).toEqual({ ok: false, message: expect.stringMatching(/^Não consegui concluir/) });
    expect(result).not.toHaveProperty("outcome");
    const last = (await eventsOf(app, ctx.callId)).at(-1);
    expect(last?.payload).not.toHaveProperty("outcome");
    expect(last?.payload.error).toMatch(/non-public address/);
    expect(calls).toBe(1);
  });

  it("erro HTTP da integração volta como ok: false com o status", async () => {
    const ctx = await fixture("webhook 500");
    const result = await runTool(tool(fakeFetch(() => new Response("boom", { status: 500 }))), { name: "abrir_chamado" }, ctx);
    expect(result).toMatchObject({ ok: false, data: { status: 500, body: "boom" } });
    expect(result.message).toMatch(/HTTP 500/);
  });

  it("sem nenhum webhook cadastrado a resposta é a mesma do nome que não existe", async () => {
    const ctx = await createFixture(app, "webhook vazio");
    const result = await runTool(tool(fakeFetch()), { name: "qualquer" }, ctx);
    expect(result).toMatchObject({ ok: false, noEffect: true, message: 'Não existe integração chamada "qualquer", e nada foi chamado. Não tente outro nome por conta própria.' });
  });

  it("o destino que responde erro já recebeu o POST: a vaga do teto fica gasta, também depois de a memória esquecer", async () => {
    const ctx = await fixture("webhook teto");
    const net = fakeFetch(() => new Response("erro", { status: 500 }));
    // Nome que não existe não chama nada e não gasta vaga.
    expect(await runTool(tool(net), { name: "nao_existe" }, ctx)).toMatchObject({ ok: false, noEffect: true });
    for (let i = 0; i < MAX_CALL_WEBHOOK_PER_CALL; i += 1) expect((await runTool(tool(net), { name: "abrir_chamado" }, ctx)).ok).toBe(false);
    expect(net.requests).toHaveLength(MAX_CALL_WEBHOOK_PER_CALL);

    expect((await runTool(tool(net), { name: "abrir_chamado" }, ctx)).message).toContain(`limite de ${MAX_CALL_WEBHOOK_PER_CALL} chamadas a call_webhook`);
    // Um minuto parado: a conta volta do banco, que guardou as vagas gastas.
    ctx.advance(60_000);
    expect((await runTool(tool(net), { name: "abrir_chamado" }, ctx)).message).toContain(`limite de ${MAX_CALL_WEBHOOK_PER_CALL} chamadas a call_webhook`);
    expect(net.requests).toHaveLength(MAX_CALL_WEBHOOK_PER_CALL);
  });

  it("destino que passa do prazo: desfecho desconhecido, não erro, e a frase fica na linha do tempo", async () => {
    const ctx = await fixture("webhook lento");
    let calls = 0;
    // Servidor falso lento: só "responde" quando o prazo aborta o pedido.
    const slow: typeof fetch = (_input, init) => {
      calls += 1;
      return new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    };
    const result = await runTool(createCallWebhook({ fetch: slow, lookup: fakeLookup(), timeoutMs: 5, secretKey: () => secretKey }), { name: "abrir_chamado", payload: { assunto: "x" } }, ctx);

    expect(calls).toBe(1);
    expect(result).toEqual({
      ok: false,
      outcome: "unknown",
      message:
        'A integração "abrir_chamado" não respondeu a tempo. Não sei se o pedido foi registrado. NÃO chame de novo sem confirmar com a pessoa. Diga à pessoa que não foi possível confirmar agora e que ela pode ligar de novo mais tarde para saber. Não diga que alguém vai entrar em contato: ninguém foi avisado.',
    });
    const last = (await eventsOf(app, ctx.callId)).at(-1);
    expect(last?.kind).toBe("tool_result");
    expect(last?.payload).toMatchObject({ name: "call_webhook", ok: false, outcome: "unknown", message: expect.stringContaining("não respondeu a tempo"), spent: true });
    // Não é a falha genérica: nada de "Não consegui concluir" nem detalhe de erro.
    expect(last?.payload.error).toBeUndefined();
  });

  describe("destino que passa do prazo: a frase só manda usar a ferramenta que o motor recebeu", () => {
    const slow: typeof fetch = (_input, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)));
    const promise = /verific|retorno|vamos te ligar|ligaremos|entraremos em contato/i;

    /** Roda o webhook lento com as ferramentas dadas e devolve a `message` gravada no `tool_result`. */
    async function recorded(label: string, offeredTools?: ReadonlySet<string>): Promise<string> {
      const ctx = await fixture(label);
      const run = await runTool(createCallWebhook({ fetch: slow, lookup: fakeLookup(), timeoutMs: 5, secretKey: () => secretKey }), { name: "abrir_chamado" }, { ...ctx, ...(offeredTools && { offeredTools }) });
      expect(run).toMatchObject({ ok: false, outcome: "unknown" });
      const last = (await eventsOf(app, ctx.callId)).at(-1);
      expect(last?.kind).toBe("tool_result");
      expect(last?.payload).toMatchObject({ name: "call_webhook", ok: false, outcome: "unknown", message: run.message });
      const message = String(last?.payload.message);
      expect(message).toContain("Não sei se o pedido foi registrado");
      expect(message).toContain("NÃO chame de novo sem confirmar com a pessoa");
      return message;
    }

    it("T1 com create_task: manda abrir a pendência para conferir a integração", async () => {
      const message = await recorded("webhook prazo T1", new Set(["call_webhook", "create_task", "end_call"]));
      expect(message).toContain('Abra com create_task uma pendência para conferir se a integração "abrir_chamado" registrou o pedido');
      expect(message).toContain("a equipe vai conferir e dar retorno");
      expect(message).not.toContain("notify_human");
    });

    it("T2 só com notify_human: manda avisar a equipe, sem citar create_task", async () => {
      const message = await recorded("webhook prazo T2", new Set(["call_webhook", "notify_human"]));
      expect(message).toContain('Avise a equipe com notify_human que a integração "abrir_chamado" não respondeu');
      expect(message).toContain("a equipe vai conferir");
      expect(message).not.toContain("create_task");
    });

    it("T3 com as duas: vale create_task", async () => {
      const message = await recorded("webhook prazo T3", new Set(["notify_human", "call_webhook", "create_task"]));
      expect(message).toContain("Abra com create_task");
      expect(message).not.toContain("notify_human");
    });

    it("T4 sem nenhuma das duas: não promete retorno e diz que a pessoa pode ligar de novo", async () => {
      const message = await recorded("webhook prazo T4", new Set(["call_webhook", "end_call", "transfer_to_human"]));
      expect(message).toContain("pode ligar de novo mais tarde");
      expect(message).not.toMatch(promise);
      expect(message).not.toMatch(/create_task|notify_human/);
    });

    it("T5 sem offeredTools (teste, rotina): igual a T4", async () => {
      const message = await recorded("webhook prazo T5");
      expect(message).toBe(await recorded("webhook prazo T5b", new Set(["call_webhook"])));
      expect(message).not.toMatch(promise);
    });

    it("a descrição não promete verificar: manda seguir a resposta da ferramenta", () => {
      const { description } = createCallWebhook();
      expect(description).toContain("Se a integração não responder a tempo, não chame de novo: siga o que a resposta da ferramenta disser.");
      expect(description).not.toMatch(/verific/i);
    });
  });

  it("o prazo gravado no webhook vale: servidor que responde em 12 s dá desconhecido com 10 e responde com 15", { timeout: 30_000 }, async () => {
    const ctx = await createFixture(app, "webhook prazo");
    await putSetting(app, ctx.organizationId, "webhooks.allowed", [
      { name: "padrao", url: "https://slow.example.com/a", timeoutSeconds: 10 },
      { name: "paciente", url: "https://slow.example.com/b", timeoutSeconds: 15 },
    ]);
    await allow(ctx.agentId, ["padrao", "paciente"]);
    // Servidor falso que leva 12 s para responder, e desiste se o pedido for abortado antes.
    const seen: Record<string, "answered" | "aborted"> = {};
    const slow: typeof fetch = (input, init) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          seen[String(input)] = "answered";
          resolve(new Response('{"ok":true}'));
        }, 12_000);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          seen[String(input)] = "aborted";
          reject(init.signal?.reason);
        });
      });
    const run = (name: string) => runTool(createCallWebhook({ fetch: slow, lookup: fakeLookup(), secretKey: () => secretKey }), { name }, ctx);

    const [short, long] = await Promise.all([run("padrao"), run("paciente")]);
    expect(short).toMatchObject({ ok: false, outcome: "unknown" });
    expect(long).toMatchObject({ ok: true, data: { status: 200, body: '{"ok":true}' } });
    // O de 10 s desistiu antes da resposta; o de 15 s esperou por ela.
    expect(seen).toEqual({ "https://slow.example.com/a": "aborted", "https://slow.example.com/b": "answered" });
  });

  it("lista gravada sem prazo continua valendo, com 10 s; prazo fora de 1 a 30 gravado por fora é recusado na leitura", async () => {
    const ctx = await createFixture(app, "webhook lista antiga");
    await putSetting(app, ctx.organizationId, "webhooks.allowed", [{ name: "antigo", url: "https://old.example.com/x" }]);
    await allow(ctx.agentId, ["antigo"]);
    const hooks = await withOrg(app, ctx.organizationId, (q) => loadAllowedWebhooks(q, secretKey));
    expect(hooks).toEqual([{ name: "antigo", url: "https://old.example.com/x", token: undefined }]);
    expect(webhookTimeoutMs(hooks[0]!)).toBe(10_000);
    expect((await runTool(tool(fakeFetch()), { name: "antigo" }, ctx)).ok).toBe(true);

    for (const bad of [0, 31]) {
      const value = JSON.stringify([{ name: "antigo", url: "https://old.example.com/x", timeoutSeconds: bad }]);
      await withOrg(app, ctx.organizationId, (q) => q.exec("update settings set value = $1 where key = 'webhooks.allowed'", [value]));
      await expect(withOrg(app, ctx.organizationId, (q) => loadAllowedWebhooks(q, secretKey))).rejects.toThrow(/malformed/);
    }
  });

  it("falha de rede segue como erro genérico, sem desfecho desconhecido", async () => {
    const ctx = await fixture("webhook rede");
    const down: typeof fetch = async () => {
      throw new TypeError("fetch failed");
    };
    const result = await runTool(createCallWebhook({ fetch: down, lookup: fakeLookup(), secretKey: () => secretKey }), { name: "abrir_chamado" }, ctx);
    expect(result).toEqual({ ok: false, message: expect.stringMatching(/^Não consegui concluir/) });
    expect((await eventsOf(app, ctx.callId)).at(-1)?.payload).not.toHaveProperty("outcome");
  });

  it("Idempotency-Key: sha256 de ligação, nome e payload com chaves ordenadas; muda com o argumento e com a ligação", async () => {
    const ctx = await fixture("webhook chave");
    const other = await fixture("webhook chave outra");
    const net = fakeFetch();
    const keyOf = async (fixtureCtx: typeof ctx, payload: Record<string, unknown>) => {
      await runTool(tool(net), { name: "abrir_chamado", payload }, fixtureCtx);
      return net.requests.at(-1)?.headers["idempotency-key"];
    };

    const first = await keyOf(ctx, { pedido: "1234", cliente: { nome: "Ana", id: 7 } });
    const expected = createHash("sha256").update(`${ctx.callId}\nabrir_chamado\n{"cliente":{"id":7,"nome":"Ana"},"pedido":"1234"}`).digest("hex");
    expect(first).toBe(expected);
    // Mesma chamada de novo: mesma chave.
    expect(await keyOf(ctx, { pedido: "1234", cliente: { nome: "Ana", id: 7 } })).toBe(first);
    // Chaves em outra ordem, em todo nível: mesma chave.
    expect(await keyOf(ctx, { cliente: { id: 7, nome: "Ana" }, pedido: "1234" })).toBe(first);
    // Argumento diferente: outra chave.
    expect(await keyOf(ctx, { pedido: "1235", cliente: { nome: "Ana", id: 7 } })).not.toBe(first);
    // Outra ligação, mesmos dados: outra chave.
    expect(await keyOf(other, { pedido: "1234", cliente: { nome: "Ana", id: 7 } })).not.toBe(first);
  });

  it("Idempotency-Key muda com a integração", async () => {
    const ctx = await fixture("webhook chave nome");
    const net = fakeFetch();
    await runTool(tool(net), { name: "abrir_chamado", payload: { a: 1 } }, ctx);
    await runTool(tool(net), { name: "consultar_pedido", payload: { a: 1 } }, ctx);
    const [a, b] = net.requests.map((request) => request.headers["idempotency-key"]);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });
});
