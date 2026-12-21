import { z } from "zod";
import { isKnownTimeZone } from "./organization-defaults";
import type { OrgQuery } from "./types";

/**
 * Horário de atendimento por organização (issue #824): as faixas em que a ligação recebida vai para
 * o agente. Fora delas, a ligação não conversa com a IA: vai para a caixa postal, quando ela está
 * ligada, ou é recusada com o motivo `outside_hours` (`apps/voice/src/inbound.ts`).
 *
 * Desligado de fábrica: atender ou não fora do expediente é escolha de quem opera. Chaves em
 * `settings`:
 *
 * - `business_hours.enabled` — só `true` liga (`businessHoursEnabledOf`).
 * - `business_hours.schedule` — as faixas, em JSON:
 *   `{ "periods": [ { "weekdays": [1,2,3,4,5], "open": "09:00", "close": "18:00" } ] }`
 *
 * O dia da semana é ISO-8601 (1 é segunda e 7 é domingo) e a hora é `HH:MM`, no fuso DA ORGANIZAÇÃO
 * — o mesmo de `outbound_policy.timezone`, que a janela de saída e o mês de custo já usam; não há
 * fuso próprio aqui, para não existir dois fusos para a mesma empresa. O relógio da máquina nunca
 * entra na conta: `openAt` lê o instante no fuso pedido, com `Intl.DateTimeFormat`, do mesmo jeito
 * que `apps/voice/src/outbound-policy.ts`.
 *
 * Uma faixa não atravessa a meia-noite: `close` tem de ser depois de `open`, no mesmo dia. Plantão
 * noturno (22:00–06:00) precisa de duas faixas e fica de fora desta fatia, como as exceções por
 * data (feriados).
 *
 * Gravação quebrada à mão não derruba a entrada: horário ligado sem faixa válida vale como horário
 * valendo (a ligação atende), e o schema é quem recusa gravação inválida pela tela.
 */
export const BUSINESS_HOURS_ENABLED_SETTING = "business_hours.enabled";
export const BUSINESS_HOURS_SCHEDULE_SETTING = "business_hours.schedule";

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
/** O fuso que vale quando a leitura da política de saída não devolve um nome conhecido. */
export const FALLBACK_TIMEZONE = "America/Sao_Paulo";

/** O dia da semana em ISO-8601: 1 é segunda e 7 é domingo (o `weekday` do `Intl` não é ISO). */
const WEEKDAY_ISO: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Minutos desde a meia-noite de um `HH:MM` já validado. */
export function minutesOfTime(time: string): number {
  const [hours = "0", minutes = "0"] = time.split(":");
  return Number(hours) * 60 + Number(minutes);
}

const timeSchema = z.string().refine((value) => HHMM.test(value), "time must be HH:MM");

/**
 * Uma faixa: os dias (ISO) e o intervalo do mesmo dia. Dias repetidos e faixa que termina antes de
 * abrir (ou na mesma hora) são recusados na gravação; faixas sobrepostas no mesmo dia não são — a
 * união é a mesma, e recusar exigiria explicar ordem que não muda o resultado.
 */
export const businessHoursPeriodSchema = z
  .object({
    weekdays: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .refine((days) => new Set(days).size === days.length, "weekdays must not repeat"),
    open: timeSchema,
    close: timeSchema,
  })
  .refine((period) => minutesOfTime(period.close) > minutesOfTime(period.open), {
    message: "close must be after open on the same day",
    path: ["close"],
  });
export type BusinessHoursPeriod = z.infer<typeof businessHoursPeriodSchema>;

export const businessHoursScheduleSchema = z.object({
  periods: z.array(businessHoursPeriodSchema).min(1).max(20),
});
export type BusinessHoursSchedule = z.infer<typeof businessHoursScheduleSchema>;

/** Só `true` liga. Ausente, `false`, texto ou número não ligam: o padrão é atender como antes. */
export function businessHoursEnabledOf(stored: unknown): boolean {
  return stored === true;
}

/** As faixas lidas de `settings`, ou `null` quando o valor gravado não passa no schema. */
export function businessHoursScheduleOf(stored: unknown): BusinessHoursSchedule | null {
  const parsed = businessHoursScheduleSchema.safeParse(stored);
  return parsed.success ? parsed.data : null;
}

/**
 * O relógio da organização num instante: o dia da semana ISO e os minutos desde a meia-noite, no
 * fuso pedido. Um fuso que o Node não conhece cai no de `FALLBACK_TIMEZONE` em vez de lançar no meio
 * de uma ligação.
 */
export function localClock(at: Date, timeZone: string): { weekday: number; minutes: number } {
  const zone = isKnownTimeZone(timeZone) ? timeZone : FALLBACK_TIMEZONE;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const part = (type: string): string => parts.find((candidate) => candidate.type === type)?.value ?? "";
  return { weekday: WEEKDAY_ISO[part("weekday")] ?? 0, minutes: Number(part("hour")) * 60 + Number(part("minute")) };
}

/**
 * O instante cai dentro de alguma faixa? O começo é inclusivo e o fim é exclusivo: às 09:00 a
 * empresa está aberta e às 18:00 já está fechada — é o que evita duas faixas encostadas (09:00–12:00
 * e 12:00–18:00) atenderem o mesmo minuto duas vezes e o que faz uma faixa de um minuto (09:00–09:01)
 * valer um minuto.
 */
export function openAt(schedule: BusinessHoursSchedule, timeZone: string, at: Date): boolean {
  const clock = localClock(at, timeZone);
  return schedule.periods.some(
    (period) =>
      period.weekdays.includes(clock.weekday) &&
      minutesOfTime(period.open) <= clock.minutes &&
      clock.minutes < minutesOfTime(period.close),
  );
}

/**
 * Fora do horário de atendimento da organização neste instante? `false` quando o horário está
 * desligado, ou quando ele está ligado sem faixa válida: configuração quebrada não cala a IA.
 *
 * O fuso vem de `outbound_policy.timezone`, o da organização — o mesmo da janela de saída e do mês
 * de custo. Sem linha de saída, vale o padrão da coluna.
 */
export async function outsideBusinessHours(q: OrgQuery, at: Date): Promise<boolean> {
  const stored = await q.many<{ key: string; value: unknown }>("select key, value from settings where organization_id = $1 and key = any($2::text[])", [
    q.organizationId,
    [BUSINESS_HOURS_ENABLED_SETTING, BUSINESS_HOURS_SCHEDULE_SETTING],
  ]);
  const valueOf = (key: string): unknown => stored.find((row) => row.key === key)?.value;
  if (!businessHoursEnabledOf(valueOf(BUSINESS_HOURS_ENABLED_SETTING))) return false;
  const schedule = businessHoursScheduleOf(valueOf(BUSINESS_HOURS_SCHEDULE_SETTING));
  if (!schedule) return false;
  const row = await q.one<{ timezone: string }>("select coalesce((select timezone from outbound_policy where organization_id = $1), $2) as timezone", [
    q.organizationId,
    FALLBACK_TIMEZONE,
  ]);
  return !openAt(schedule, row?.timezone ?? FALLBACK_TIMEZONE, at);
}
