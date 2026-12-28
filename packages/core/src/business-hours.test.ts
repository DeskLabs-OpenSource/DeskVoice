import { describe, expect, it } from "vitest";
import {
  businessHoursEnabledOf,
  businessHoursScheduleOf,
  businessHoursScheduleSchema,
  localClock,
  minutesOfTime,
  openAt,
  type BusinessHoursSchedule,
} from "./business-hours";

// Segunda a sexta, 9h às 18h em São Paulo (UTC-3 o ano todo desde 2019).
const weekdays = businessHoursScheduleSchema.parse({ periods: [{ weekdays: [1, 2, 3, 4, 5], open: "09:00", close: "18:00" }] });
// Segunda 02/03/2026, 12:00 UTC = 09:00 em São Paulo.
const at = (iso: string): Date => new Date(iso);

describe("horário de atendimento", () => {
  it("lê as faixas e só liga com `true`", () => {
    expect(businessHoursEnabledOf(true)).toBe(true);
    expect(businessHoursEnabledOf("true")).toBe(false);
    expect(businessHoursEnabledOf(undefined)).toBe(false);
    expect(businessHoursScheduleOf({ periods: [{ weekdays: [1], open: "09:00", close: "18:00" }] })).toEqual({
      periods: [{ weekdays: [1], open: "09:00", close: "18:00" }],
    });
    expect(businessHoursScheduleOf({ periods: [] })).toBeNull();
    expect(businessHoursScheduleOf({ periods: [{ weekdays: [0], open: "09:00", close: "18:00" }] })).toBeNull();
    expect(businessHoursScheduleOf("nada")).toBeNull();
  });

  it("recusa faixa que atravessa a meia-noite, dia repetido e lista vazia", () => {
    expect(businessHoursScheduleSchema.safeParse({ periods: [{ weekdays: [1], open: "22:00", close: "06:00" }] }).success).toBe(false);
    expect(businessHoursScheduleSchema.safeParse({ periods: [{ weekdays: [1], open: "09:00", close: "09:00" }] }).success).toBe(false);
    expect(businessHoursScheduleSchema.safeParse({ periods: [{ weekdays: [1, 1], open: "09:00", close: "18:00" }] }).success).toBe(false);
    expect(businessHoursScheduleSchema.safeParse({ periods: [{ weekdays: [1], open: "9:00", close: "18:00" }] }).success).toBe(false);
    expect(businessHoursScheduleSchema.safeParse({ periods: [] }).success).toBe(false);
  });

  it("o começo é inclusivo e o fim é exclusivo", () => {
    const zone = "America/Sao_Paulo";
    expect(openAt(weekdays, zone, at("2026-03-02T08:59:59-03:00"))).toBe(false);
    expect(openAt(weekdays, zone, at("2026-03-02T09:00:00-03:00"))).toBe(true);
    expect(openAt(weekdays, zone, at("2026-03-02T17:59:59-03:00"))).toBe(true);
    expect(openAt(weekdays, zone, at("2026-03-02T18:00:00-03:00"))).toBe(false);
  });

  it("respeita o dia da semana: sábado e domingo fechados", () => {
    const zone = "America/Sao_Paulo";
    expect(openAt(weekdays, zone, at("2026-03-06T15:00:00-03:00"))).toBe(true);
    expect(openAt(weekdays, zone, at("2026-03-07T15:00:00-03:00"))).toBe(false);
    expect(openAt(weekdays, zone, at("2026-03-08T15:00:00-03:00"))).toBe(false);
  });

  it("lê o instante no fuso da organização, nunca no relógio da máquina", () => {
    // 21:30 UTC de segunda é 17:30 em Manaus (aberto) e 18:30 em São Paulo (fechado).
    const instant = at("2026-03-02T21:30:00Z");
    expect(openAt(weekdays, "America/Manaus", instant)).toBe(true);
    expect(openAt(weekdays, "America/Sao_Paulo", instant)).toBe(false);
    // 20:00 UTC de segunda é 05:00 de terça em Tóquio: o dia da semana também muda com o fuso.
    expect(localClock(at("2026-03-02T20:00:00Z"), "Asia/Tokyo")).toEqual({ weekday: 2, minutes: 5 * 60 });
    expect(localClock(at("2026-03-02T20:00:00Z"), "America/Sao_Paulo")).toEqual({ weekday: 1, minutes: 17 * 60 });
  });

  it("duas faixas encostadas não abrem o mesmo minuto duas vezes e uma faixa de um minuto vale um minuto", () => {
    const schedule: BusinessHoursSchedule = businessHoursScheduleSchema.parse({
      periods: [
        { weekdays: [1], open: "09:00", close: "12:00" },
        { weekdays: [1], open: "12:00", close: "18:00" },
        { weekdays: [2], open: "10:00", close: "10:01" },
      ],
    });
    expect(minutesOfTime("09:30")).toBe(570);
    expect(openAt(schedule, "America/Sao_Paulo", at("2026-03-02T12:00:00Z"))).toBe(true);
    expect(openAt(schedule, "America/Sao_Paulo", at("2026-03-03T13:00:59Z"))).toBe(true);
    expect(openAt(schedule, "America/Sao_Paulo", at("2026-03-03T13:01:00Z"))).toBe(false);
  });

  it("fuso desconhecido cai no de fábrica em vez de lançar", () => {
    expect(localClock(at("2026-03-02T12:00:00Z"), "Não/Existe")).toEqual({ weekday: 1, minutes: 9 * 60 });
  });
});
