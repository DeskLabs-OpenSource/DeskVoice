import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/approvals";
import { ApprovalCard } from "./approval";
import type { Approval } from "./types";

const details = JSON.stringify({ pedido: `inicio ${"x".repeat(3000)} fim-dos-dados` }, null, 2);
const approval = (context: Record<string, unknown>): Approval => ({
  id: "a",
  callId: "c",
  question: "Posso usar a ferramenta?",
  context,
  status: "pending",
  defaultOnTimeout: "denied",
  expiresAt: "2030-05-10T12:02:00.000Z",
  decidedAt: null,
  decidedByName: null,
  from: null,
  agentName: null,
});
const html = (context: Record<string, unknown>, compact: boolean): string =>
  renderToStaticMarkup(
    createElement(LocaleProvider, { locale: "pt-BR", children: createElement(ApprovalCard, { approval: approval(context), now: Date.parse("2030-05-10T12:00:00Z"), compact, unknownCaller: "?" }) }),
  );

describe("pedido de aprovação: quem aprova vê os dados inteiros", () => {
  it.each([[false], [true]])("os dados aparecem abertos e sem corte ao lado do botão de aprovar (faixa: %s)", (compact) => {
    const shown = html({ text: "Confira.", details }, compact);
    expect(shown).toContain('<details open="">');
    expect(shown).toContain(ptBR.details);
    expect(shown).toContain("inicio xxx");
    expect(shown).toContain("fim-dos-dados");
    expect(shown).toContain("Confira.");
    expect(shown).toContain(ptBR.approve);
  });

  it.each([[false], [true]])("pergunta, contexto e dados quebram palavra longa: um link não empurra o texto para fora da tela (faixa: %s)", (compact) => {
    expect(html({ text: "Confira.", details }, compact).match(/wrap-anywhere/g)).toHaveLength(3);
  });

  it("sem dados à parte (request_approval e WhatsApp), o bloco não aparece", () => {
    expect(html({ text: "Cliente antiga" }, false)).not.toContain(ptBR.details);
  });
});
