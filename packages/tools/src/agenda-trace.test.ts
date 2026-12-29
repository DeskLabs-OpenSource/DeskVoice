import { describe, expect, it } from "vitest";
import { contextoDaAgenda, crmSimulado } from "../test/agenda";
import { AgendaError, type AgendaClient, type AgendaWriteTrace } from "./connectors/agenda";
import { createAgendaMarcar } from "./tools/agenda_marcar";
import { createAgendaMarcarPedido } from "./tools/agenda_marcar_pedido";
import { createAgendaRemarcar } from "./tools/agenda_remarcar";

const trace: AgendaWriteTrace = { idempotencyKey: "5f0c1c1e-8a52-4c7e-9a43-2f6d0f2b9e10", requestId: "req-1" };
const NO_AR = { id: "a", startsAt: "2026-11-18T09:00:00-03:00", awaitingConfirmation: false, trace };
const HORARIO = "2026-11-18T09:00:00-03:00";

/** As três escritas, com a agenda respondendo `responde`. */
const escritas = (parte: Partial<AgendaClient>) => {
  const agenda = { ...crmSimulado(), ...parte };
  return [
    createAgendaMarcar({ agenda }).run({ service_type: "Consulta", starts_at: HORARIO, confirmed: true }, contextoDaAgenda()),
    createAgendaMarcarPedido({ agenda }).run({ service_type: "Consulta", day: "2026-11-18", time: "09:00", confirmed: true }, contextoDaAgenda()),
    createAgendaRemarcar({ agenda }).run({ appointment_id: "a", starts_at: HORARIO, confirmed: true }, contextoDaAgenda()),
  ];
};

describe("o rastro da escrita na agenda chega ao resultado da ferramenta", () => {
  it("na escrita que deu certo, fora de data, que vai ao modelo", async () => {
    for (const result of await Promise.all(escritas({ book: async () => NO_AR, bookAt: async () => ({ booked: true, appointment: NO_AR, trace }), reschedule: async () => NO_AR }))) {
      expect(result).toMatchObject({ ok: true, trace });
      expect(JSON.stringify(result.data)).not.toContain(trace.idempotencyKey);
    }
  });

  it("no horário ocupado", async () => {
    const [, ocupado] = await Promise.all(escritas({ bookAt: async () => ({ booked: false, timezone: "America/Sao_Paulo", alternatives: [], trace }) }));
    expect(ocupado).toMatchObject({ ok: false, trace });
  });

  it.each(["uncertain", "refused", "unavailable"] as const)("na falha %s", async (kind) => {
    const falha = async (): Promise<never> => {
      throw new AgendaError(kind, "x", "other", trace);
    };
    for (const result of await Promise.all(escritas({ book: falha, bookAt: falha, reschedule: falha }))) expect(result).toMatchObject({ ok: false, trace });
  });

  it("o motivo da falha sai em `reason`, que o runTool grava e não entrega ao modelo; sem motivo, nada", async () => {
    const falhou = (failure?: "unauthorized") => async (): Promise<never> => {
      throw new AgendaError("unavailable", "HTTP 401", "other", undefined, failure);
    };
    for (const result of await Promise.all(escritas({ book: falhou("unauthorized"), bookAt: falhou("unauthorized"), reschedule: falhou("unauthorized") }))) {
      expect(result.reason).toBe("unauthorized");
      expect(result.message).not.toContain("401");
    }
    for (const result of await Promise.all(escritas({ book: falhou(), bookAt: falhou(), reschedule: falhou() }))) expect(result).not.toHaveProperty("reason");
  });
});
