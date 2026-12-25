// "Falar com o agente" e o Playground ligam pelo motor efetivo: o Pipeline gravado tem precedência
// sobre `engine`, como no servidor (`apps/voice/src/web-calls.ts`). O teste do helper não vê a página.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import talk from "../i18n/pt-BR/talk";
import type * as Api from "./api";

const data: Record<string, unknown> = { "/playground/scenarios": [], "/playground/sessions": [] };
vi.mock("./api", async (original) => ({ ...(await original<typeof Api>()), useApi: (path: string | null) => ({ data: path === null ? undefined : data[path], reload: () => undefined }) }));

const { default: TalkPage } = await import("../app/(app)/calls/talk/page");
const { default: PlaygroundPage } = await import("../app/(app)/playground/page");

const pieces = { transcriber: "openai", brain: "openai", model: "modelo-a", synthesizer: "elevenlabs", voiceId: "v-bia" };
const simulated = { id: "simulated", label: "Simulado", requiresKey: false, keyConfigured: false };
const pipeline = { id: "pipeline", label: "Pipeline", assembled: true, unavailable: null, requiresKey: false, keyConfigured: false };

/** A marca de abertura do botão Ligar; falha se a página não chegou a desenhá-lo. */
function callButton(page: () => unknown): string {
  const html = renderToStaticMarkup(createElement(page as () => null));
  const button = (html.match(/<button.*?<\/button>/gs) ?? []).find((candidate) => candidate.endsWith(`${talk.call}</button>`));
  if (!button) throw new Error("a página não desenhou o botão Ligar");
  return button.slice(0, button.indexOf(">") + 1);
}

describe.each([
  ["Falar com o agente", TalkPage],
  ["Playground", PlaygroundPage],
])("%s", (_name, page) => {
  beforeEach(() => {
    data["/agents"] = [{ id: "a1", name: "Bia", roleLabel: null, enabled: true, engine: "simulated", pipeline: pieces }];
    data["/engines"] = [simulated, pipeline];
  });

  it("liga com o Pipeline gravado, mesmo com o simulado em `engine`", () => {
    expect(callButton(page)).not.toMatch(/\sdisabled=/);
  });

  it("não liga com o Pipeline sem transcrição disponível", () => {
    data["/engines"] = [simulated, { ...pipeline, unavailable: { reason: "no_transcriber_key" } }];
    expect(callButton(page)).toMatch(/\sdisabled=/);
  });

  it("não liga com o agente simulado de verdade", () => {
    data["/agents"] = [{ id: "a1", name: "Bia", roleLabel: null, enabled: true, engine: "simulated", pipeline: null }];
    expect(callButton(page)).toMatch(/\sdisabled=/);
  });
});
