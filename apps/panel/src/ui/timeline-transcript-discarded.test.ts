import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/timeline";
import es from "../i18n/es/timeline";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/timeline";
import type { CallEvent } from "./types";
import { Timeline } from "./timeline";

/** O eco do vocabulário descartado, como `call-session.ts` o grava: `{ reason, words }`, sem o texto (DESA-588). */
const events = [
  { id: "1", kind: "transcript_discarded", at: "2026-12-01T12:00:05.000Z", payload: { reason: "echoed_vocabulary", words: 13 } },
  { id: "2", kind: "call_ended", at: "2026-12-01T12:00:20.000Z", payload: { status: "completed", reason: "caller_hangup", costCents: 1, seconds: 20 } },
] as CallEvent[];

const visible = (locale: "pt-BR" | "en" | "es"): string =>
  renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(Timeline, { events, live: false, agentName: "Ana" }) }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'");

describe("linha do tempo: a transcrição descartada por ser eco do vocabulário", () => {
  it("o evento tem frase própria nos três idiomas, com o número de palavras, e nunca o nome cru", () => {
    for (const [locale, dict] of [["pt-BR", ptBR], ["en", en], ["es", es]] as const) {
      const html = visible(locale);
      expect(html).toContain(dict.events.transcript_discarded.replace("{words}", "13"));
      expect(html).not.toContain("transcript_discarded");
      expect(html).not.toContain(dict.events.unknown);
    }
  });
});
