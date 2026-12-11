import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/timeline";
import es from "../i18n/es/timeline";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/timeline";
import type { CallEvent } from "./types";
import { Timeline } from "./timeline";

/** O aviso cortado por quem desligou, como `call-session.ts` o grava: `{ heardMs }`, sem o texto (#743). */
const events = [
  { id: "1", kind: "recording_notice_cut", at: "2026-12-01T12:00:05.000Z", payload: { heardMs: 1250 } },
  { id: "2", kind: "call_ended", at: "2026-12-01T12:00:20.000Z", payload: { status: "completed", reason: "caller_hangup", costCents: 1, seconds: 20 } },
] as CallEvent[];

const visible = (locale: "pt-BR" | "en" | "es"): string =>
  renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(Timeline, { events, live: false, agentName: "Ana" }) }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'");

describe("linha do tempo: o aviso de gravação cortado porque quem ligou desligou", () => {
  it("o evento tem frase própria nos três idiomas, com os segundos no formato do idioma, e nunca o nome cru", () => {
    for (const [locale, dict] of [["pt-BR", ptBR], ["en", en], ["es", es]] as const) {
      const html = visible(locale);
      expect(html).toContain(dict.events.recording_notice_cut.replace("{seconds}", locale === "en" ? "1.3" : "1,3"));
      expect(html).not.toContain("recording_notice_cut");
      expect(html).not.toContain(dict.events.unknown);
    }
  });
});
