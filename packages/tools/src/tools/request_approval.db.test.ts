import { withSystem, type ApprovalOutcome } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { createCall, openTestDbs } from "../../../core/test/helpers";
import { createFixture, createUser, eventsOf, notificationsOf, putSetting, putWhatsAppConnector, t0, tasksOf, type FakeContext } from "../../test/helpers";
import { APPROVAL_USE_WINDOW_MS, askApproval, useApproval } from "../approval";
import { MAX_REQUEST_APPROVAL_PER_CALL, runTool } from "../run-tool";
import requestApproval from "./request_approval";

const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const args = { question: "Posso dar 10% de desconto no plano anual?", context: "Cliente há 3 anos, ameaça cancelar.", timeout_seconds: 45 };

const approvalRow = (id: string): Promise<{ status: string; question: string; context: unknown; default_on_timeout: string; expires_at: Date; decided_at: Date | null } | null> =>
  withSystem(app, (q) => q.one("select status, question, context, default_on_timeout, expires_at, decided_at from approvals where id = $1", [id]));

/** Um humano decide pelo painel enquanto a ferramenta espera. */
const humanDecides = (decision: "approved" | "denied") => async (approvalId: string, ctx: FakeContext): Promise<ApprovalOutcome> => {
  ctx.advance(20_000);
  await withSystem(app, (q) => q.exec("update approvals set status = $2, decided_at = $3 where id = $1", [approvalId, decision, ctx.clock.now()]));
  return decision;
};
/** Ninguém responde: o prazo passa. */
const nobodyAnswers = async (_approvalId: string, ctx: FakeContext): Promise<ApprovalOutcome> => {
  ctx.advance(45_000);
  return "expired";
};

describe("request_approval", () => {
  it("cria a aprovação visível antes de esperar, avisa os humanos e quem está na linha, e devolve a aprovação", async () => {
    let seenWhileWaiting: Awaited<ReturnType<typeof approvalRow>> = null;
    const ctx = await createFixture(app, "approval approved", {
      onWait: async (approvalId, fixture) => {
        seenWhileWaiting = await approvalRow(approvalId);
        expect(fixture.said).toEqual([expect.stringMatching(/conferir/)]);
        return humanDecides("approved")(approvalId, fixture);
      },
    });
    await putWhatsAppConnector(app, ctx.organizationId);
    await createUser(app, ctx.organizationId, "+5531988887777");

    const result = await runTool(requestApproval, args, ctx);

    expect(result).toMatchObject({ ok: true, data: { outcome: "approved", decision: "approved" } });
    expect(result.message).toMatch(/APROVOU/);
    expect(ctx.waits).toEqual([{ approvalId: expect.any(String), timeoutMs: 45_000 }]);
    // Confirmada no banco enquanto a ferramenta ainda esperava: é o que deixa o painel decidir.
    expect(seenWhileWaiting).toEqual({
      status: "pending",
      question: args.question,
      context: { text: args.context },
      default_on_timeout: "denied",
      expires_at: new Date(t0.getTime() + 45_000),
      decided_at: null,
    });
    expect((await notificationsOf(app, ctx.organizationId)).map(({ channel, target }) => ({ channel, target }))).toEqual([
      { channel: "panel", target: null },
      { channel: "whatsapp", target: "+5531988887777" },
    ]);

    const events = await eventsOf(app, ctx.callId);
    expect(events.map((event) => event.kind)).toEqual(["tool_called", "approval_requested", "approval_decided", "tool_result"]);
    const approvalId = ctx.waits[0]?.approvalId;
    expect(events[1]).toEqual({
      kind: "approval_requested",
      at: t0,
      payload: { approvalId, question: args.question, context: args.context, defaultOnTimeout: "denied", expiresAt: "2030-05-10T12:00:45.000Z", tool: "request_approval" },
    });
    expect(events[2]).toEqual({ kind: "approval_decided", at: new Date(t0.getTime() + 20_000), payload: { approvalId, outcome: "approved", decision: "approved" } });
  });

  it("a aprovação é da pergunta feita, sai marcada como usada e não serve a outra ação, a outra ligação nem duas vezes", async () => {
    const ctx = await createFixture(app, "approval bound", { onWait: humanDecides("approved") });
    // Outra ligação da mesma organização: aqui quem segura é a conferência, e não o isolamento do banco.
    const other = { ...ctx, callId: await createCall(app, ctx.organizationId, t0) };
    const action = { tool: "crm__cancelar", content: { b: 1, a: { d: 2, c: 3 } } };
    const ask = () => askApproval(ctx, { question: "Pode?", context: "Contexto.", defaultOnTimeout: "denied", timeoutSeconds: 45, say: "Um instante.", action });

    const { approvalId } = await ask();
    expect(await useApproval(ctx, approvalId, { ...action, tool: "crm__criar" })).toBe(false);
    expect(await useApproval(ctx, approvalId, { ...action, content: { b: 2, a: { d: 2, c: 3 } } })).toBe(false);
    expect(await useApproval(other, approvalId, action)).toBe(false);
    // A ordem das chaves não muda a ação. De dois usos ao mesmo tempo, passa um.
    const same = { tool: action.tool, content: { a: { c: 3, d: 2 }, b: 1 } };
    expect((await Promise.all([useApproval(ctx, approvalId, same), useApproval(ctx, approvalId, same)])).sort()).toEqual([false, true]);
    expect(await useApproval(ctx, approvalId, action)).toBe(false);

    // Vale um minuto depois da decisão, e não mais.
    const late = await ask();
    ctx.advance(APPROVAL_USE_WINDOW_MS + 1);
    expect(await useApproval(ctx, late.approvalId, action)).toBe(false);
    const inTime = await ask();
    ctx.advance(APPROVAL_USE_WINDOW_MS);
    expect(await useApproval(ctx, inTime.approvalId, action)).toBe(true);

    await runTool(requestApproval, args, ctx);
    const row = await withSystem(app, (q) => q.one<{ tool: string; consumed_at: Date | null }>("select tool, consumed_at from approvals where id = $1", [ctx.waits.at(-1)?.approvalId]));
    expect(row).toEqual({ tool: "request_approval", consumed_at: ctx.clock.now() });
  });

  it("quem aprova vê o caractere invisível, e a aprovação continua sendo do conteúdo como ele é", async () => {
    const ctx = await createFixture(app, "approval unseen", { onWait: humanDecides("approved") });
    const action = { tool: "crm__pagar", content: { texto: "Pagar \u202e001" } };
    const { approvalId } = await askApproval(ctx, { question: "Pode \u202e?", context: "Para\u200b Ana.", details: "Pagar \u202e001", defaultOnTimeout: "denied", timeoutSeconds: 45, say: "Um instante.", action });
    expect(await approvalRow(approvalId)).toMatchObject({ question: "Pode <U+202E>?", context: { text: "Para<U+200B> Ana.", details: "Pagar <U+202E>001" } });
    expect(await useApproval(ctx, approvalId, { ...action, content: { texto: "Pagar 001" } })).toBe(false);
    expect(await useApproval(ctx, approvalId, action)).toBe(true);
  });

  it("aprovação que não vale mais na hora de entregar ao modelo vira recusa", async () => {
    const ctx = await createFixture(app, "approval stale", {
      onWait: async (approvalId, fixture) => {
        await humanDecides("approved")(approvalId, fixture);
        fixture.advance(10 * 60_000);
        return "approved";
      },
    });
    const result = await runTool(requestApproval, args, ctx);
    expect(result).toMatchObject({ data: { decision: "denied" } });
    expect(result.message).toMatch(/NÃO prossiga/);
    expect(result.message).not.toMatch(/APROVOU/);
  });

  it("devolve a negação com instrução de não prosseguir", async () => {
    const ctx = await createFixture(app, "approval denied", { onWait: humanDecides("denied") });
    const result = await runTool(requestApproval, args, ctx);
    expect(result).toMatchObject({ ok: true, data: { outcome: "denied", decision: "denied" } });
    expect(result.message).toMatch(/NEGOU/);
    expect(result.message).toMatch(/NÃO prossiga/);
  });

  it("o modelo não escolhe o que vale sem resposta: default_on_timeout no argumento é ignorado e o pedido expira como negado", async () => {
    const ctx = await createFixture(app, "approval model default ignored", { onWait: nobodyAnswers });
    const result = await runTool(requestApproval, { ...args, default_on_timeout: "approved" }, ctx);

    expect(result).toMatchObject({ ok: true, data: { outcome: "expired", decision: "denied" } });
    expect(result.message).toMatch(/Ninguém respondeu no prazo/);
    expect(result.message).toMatch(/tratar como NEGADO/);
    expect(result.message).toMatch(/NÃO prossiga/);
    const approvalId = ctx.waits[0]?.approvalId ?? "";
    expect(await approvalRow(approvalId)).toMatchObject({ status: "expired", default_on_timeout: "denied", decided_at: new Date(t0.getTime() + 45_000) });
    expect((await eventsOf(app, ctx.callId)).at(-2)?.payload).toEqual({ approvalId, outcome: "expired", decision: "denied" });
  });

  it("com o ajuste do operador em approved, o pedido sem resposta expira como aprovado", async () => {
    const ctx = await createFixture(app, "approval operator approved", { onWait: nobodyAnswers });
    await putSetting(app, ctx.organizationId, "approvals.default_on_timeout", "approved", false);
    const result = await runTool(requestApproval, args, ctx);

    expect(result).toMatchObject({ ok: true, data: { outcome: "expired", decision: "approved" } });
    expect(result.message).toMatch(/tratar como APROVADO/);
    expect(result.message).toMatch(/Prossiga/);
    expect(await approvalRow(ctx.waits[0]?.approvalId ?? "")).toMatchObject({ status: "expired", default_on_timeout: "approved" });
  });

  it.each(["yes", true, { value: "approved" }])("ajuste do operador inválido (%j) vale como negar", async (value) => {
    const ctx = await createFixture(app, `approval operator invalid ${JSON.stringify(value)}`, { onWait: nobodyAnswers });
    await putSetting(app, ctx.organizationId, "approvals.default_on_timeout", value, false);
    expect(await runTool(requestApproval, args, ctx)).toMatchObject({ ok: true, data: { outcome: "expired", decision: "denied" } });
  });

  it("enfileira exatamente uma tarefa de expiração do pedido, para a hora do prazo", async () => {
    const ctx = await createFixture(app, "approval expiry task", { onWait: humanDecides("approved") });
    await runTool(requestApproval, args, ctx);
    const expiry = (await tasksOf(app, ctx.organizationId)).filter((task) => task.kind.startsWith("expire"));
    expect(expiry).toEqual([
      expect.objectContaining({ kind: "expire_approval", payload: { approvalId: ctx.waits[0]?.approvalId }, status: "queued", run_at: new Date(t0.getTime() + 45_000), call_id: ctx.callId }),
    ]);
  });

  it("se a rotina expire_approval já venceu a linha, o resultado é o mesmo e a linha não é regravada", async () => {
    const routineAt = new Date(t0.getTime() + 46_000);
    const ctx = await createFixture(app, "approval expired by routine", {
      onWait: async (approvalId, fixture) => {
        fixture.advance(50_000);
        await withSystem(app, (q) => q.exec("update approvals set status = 'expired', decided_at = $2 where id = $1", [approvalId, routineAt]));
        return "expired";
      },
    });
    const result = await runTool(requestApproval, args, ctx);
    expect(result).toMatchObject({ ok: true, data: { outcome: "expired", decision: "denied" } });
    expect(await approvalRow(ctx.waits[0]?.approvalId ?? "")).toMatchObject({ status: "expired", decided_at: routineAt });
  });

  it("decisão humana no último instante vence o prazo estourado", async () => {
    const ctx = await createFixture(app, "approval last second", {
      onWait: async (approvalId, fixture) => {
        await humanDecides("approved")(approvalId, fixture);
        return "expired";
      },
    });
    const result = await runTool(requestApproval, args, ctx);
    expect(result).toMatchObject({ ok: true, data: { outcome: "approved", decision: "approved" } });
    expect(await approvalRow(ctx.waits[0]?.approvalId ?? "")).toMatchObject({ status: "approved" });
  });

  it.each([
    [undefined, 120],
    [5, 30],
    [29, 30],
    [30, 30],
    [45.4, 45],
    [300, 300],
    [3600, 300],
  ])("prazo %s vira %s segundos: fora de 30 a 300 é trazido para a faixa, e sem valor vale 120", async (asked, expected) => {
    const ctx = await createFixture(app, `approval timeout ${asked}`, { onWait: humanDecides("approved") });
    const { timeout_seconds: _unused, ...rest } = args;
    await runTool(requestApproval, asked === undefined ? rest : { ...rest, timeout_seconds: asked }, ctx);
    expect(ctx.waits).toEqual([{ approvalId: expect.any(String), timeoutMs: expected * 1000 }]);
    expect((await approvalRow(ctx.waits[0]?.approvalId ?? ""))?.expires_at).toEqual(new Date(t0.getTime() + expected * 1000));
  });

  it("conta tentativas: depois de três pedidos negados ou expirados, o quarto não avisa ninguém", async () => {
    const ctx = await createFixture(app, "approval teto", { onWait: humanDecides("denied") });
    for (let i = 0; i < MAX_REQUEST_APPROVAL_PER_CALL; i += 1) {
      expect(await runTool(requestApproval, args, ctx)).toMatchObject({ ok: true, data: { decision: "denied" } });
    }
    const refused = await runTool(requestApproval, args, ctx);
    expect(refused.ok).toBe(false);
    expect(refused.message).toContain(`limite de ${MAX_REQUEST_APPROVAL_PER_CALL} chamadas a request_approval`);
    expect(ctx.waits).toHaveLength(MAX_REQUEST_APPROVAL_PER_CALL);
    const asked = await withSystem(app, (q) => q.one<{ count: string }>("select count(*) as count from approvals where call_id = $1", [ctx.callId]));
    expect(Number(asked?.count)).toBe(MAX_REQUEST_APPROVAL_PER_CALL);
  });
});
