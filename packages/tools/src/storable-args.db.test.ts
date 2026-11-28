// O texto que o banco não guarda sai na entrada do `runTool`: a ferramenta, o teto do registro e o `tool_called` veem o mesmo valor.
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { openTestDbs } from "../../core/test/helpers";
import { createFixture, eventsOf } from "../test/helpers";
import { runTool } from "./run-tool";
import { TOOL_CALLED_ARGS_MAX } from "./text-limits";
import type { Tool } from "./types";

const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("os argumentos que chegam à ferramenta", () => {
  it("um surrogate sozinho chega como U+FFFD e um U+0000 sai, e o tool_called grava o mesmo valor que a ferramenta recebeu", async () => {
    const received: unknown[] = [];
    const echo: Tool = {
      name: "eco",
      description: "Devolve o texto (teste).",
      parameters: { type: "object", properties: { x: { type: "string" } } },
      inputSchema: z.object({ x: z.string() }),
      run: async (args) => {
        received.push(args);
        return { ok: true, message: "ok" };
      },
    };
    const ctx = await createFixture(app, "argumentos guardáveis");
    const result = await runTool(echo, { x: "Quer\ud800 a\u0000 recepção \u0001 😀 \\u0000" }, ctx);

    expect(result.ok).toBe(true);
    expect(received).toEqual([{ x: "Quer� a recepção \u0001 😀 \\u0000" }]);
    const called = (await eventsOf(app, ctx.callId)).find((event) => event.kind === "tool_called")?.payload;
    expect(called).toEqual({ name: "eco", args: received[0] });
  });

  it("o teto do registro mede o texto já limpo: 15.980 caracteres e 10 U+0000 cabem, e o tool_called grava os argumentos inteiros", async () => {
    const received: unknown[] = [];
    const echo: Tool = {
      name: "eco",
      description: "Devolve o texto (teste).",
      parameters: { type: "object", properties: { x: { type: "string" } } },
      inputSchema: z.object({ x: z.string() }),
      run: async (args) => {
        received.push(args);
        return { ok: true, message: "ok" };
      },
    };
    const text = "a".repeat(15_980);
    const rawArgs = { x: text + "\u0000".repeat(10) };
    // Cru, cada U+0000 vira `\u0000` (6 caracteres) no JSON e passa do teto; limpo, cabe.
    expect(JSON.stringify(rawArgs).length).toBeGreaterThan(TOOL_CALLED_ARGS_MAX);
    expect(JSON.stringify({ x: text }).length).toBeLessThanOrEqual(TOOL_CALLED_ARGS_MAX);

    const ctx = await createFixture(app, "teto medido no texto limpo");
    const result = await runTool(echo, rawArgs, ctx);

    expect(result.ok).toBe(true);
    expect(received).toEqual([{ x: text }]);
    const called = (await eventsOf(app, ctx.callId)).find((event) => event.kind === "tool_called")?.payload;
    expect(called).toEqual({ name: "eco", args: { x: text } });
  });
});
