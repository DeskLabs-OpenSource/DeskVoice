import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/timeline";
import es from "../i18n/es/timeline";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/timeline";
import type { CallEvent } from "./types";
import { Timeline } from "./timeline";

const DICTS = [["pt-BR", ptBR], ["en", en], ["es", es]] as const;

const visible = (locale: "pt-BR" | "en" | "es", payload: Record<string, unknown>): string => {
  const event = { id: "1", kind: "agenda_write_settled", at: "2026-12-29T12:00:00.000Z", payload } as CallEvent;
  return renderToStaticMarkup(createElement(LocaleProvider, { locale, children: createElement(Timeline, { events: [event], live: false, agentName: "Ana" }) }))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
};

describe("linha do tempo: a marcação conferida depois da ligação (registro 0025)", () => {
  it("cada desfecho tem título e frase nos três idiomas, com o rastro para achar no CRM", () => {
    for (const [locale, { events }] of DICTS) {
      for (const outcome of ["applied", "not_applied"] as const) {
        const html = visible(locale, { tool: "crm_reschedule_appointment", outcome, settledBy: "receipt", trace: { idempotencyKey: "chave-1", appointmentId: "compromisso-1" } });
        expect(html).toContain(events.agenda_reschedule_settled[outcome]);
        expect(html).toContain(events.agenda_write_settled_body);
        expect(html).toContain("compromisso-1");
        expect(html).not.toContain(events.unknown);
      }
    }
  });

  it("sem desfecho, diz por que e não afirma que marcou nem que não marcou", () => {
    for (const [locale, { events }] of DICTS) {
      for (const reason of ["no_proof", "no_protocol", "expired", "crm_changed", "suspended"]) {
        const html = visible(locale, { tool: "crm_book_appointment", outcome: "unknown", reason, trace: { idempotencyKey: "chave-1" } });
        expect(html).toContain(events.agenda_booking_settled.unknown);
        expect(html).toContain(events.agenda_write_reasons[reason] ?? "falta a frase");
        expect(html).not.toContain(events.agenda_write_settled_body);
      }
    }
  });
});
