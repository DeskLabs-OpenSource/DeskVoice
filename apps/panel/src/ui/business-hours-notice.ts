/** Uma faixa do horário de atendimento, como a tela e `business-hours.ts` a guardam. */
export type BusinessHoursPeriod = { weekdays: readonly number[]; open: string; close: string };

const samePeriod = (a: BusinessHoursPeriod, b: BusinessHoursPeriod): boolean =>
  a.open === b.open && a.close === b.close && [...a.weekdays].sort((x, y) => x - y).join() === [...b.weekdays].sort((x, y) => x - y).join();

/**
 * O aviso da tela do horário de atendimento. Ele compara o que está salvo, que é o que vale na
 * ligação, com o que a tela mostra (PR 825):
 * - `empty`: nada salvo, então o horário não vale e as ligações seguem sendo atendidas;
 * - `unsaved`: as faixas mostradas diferem das salvas, então ainda vale o que está salvo;
 * - `null`: a tela mostra o que vale.
 */
export function businessHoursNotice(saved: readonly BusinessHoursPeriod[] | null | undefined, shown: readonly BusinessHoursPeriod[]): "empty" | "unsaved" | null {
  const stored = saved ?? [];
  if (stored.length === 0) return "empty";
  const same = stored.length === shown.length && stored.every((period, index) => samePeriod(period, shown[index] as BusinessHoursPeriod));
  return same ? null : "unsaved";
}
