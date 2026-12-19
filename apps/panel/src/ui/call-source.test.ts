import { describe, expect, it } from "vitest";
import { ALL_SOURCES, NO_SOURCE, matchesSource, sourceInEffect, sourcesOf } from "./call-source";

describe("filtro por origem da ligação (issue 801)", () => {
  const calls = [{ sourceLabel: "Site" }, { sourceLabel: null }, { sourceLabel: "Perfil do Google" }, { sourceLabel: "Site" }];

  it("lista cada nome uma vez, em ordem, sem as ligações sem nome", () => {
    expect(sourcesOf(calls)).toEqual(["Perfil do Google", "Site"]);
    expect(sourcesOf([{ sourceLabel: null }])).toEqual([]);
  });

  it("todas passam sem filtro", () => {
    expect(calls.filter((call) => matchesSource(call, ALL_SOURCES))).toHaveLength(4);
  });

  it("um nome deixa só as ligações dele", () => {
    expect(calls.filter((call) => matchesSource(call, "Site"))).toEqual([{ sourceLabel: "Site" }, { sourceLabel: "Site" }]);
  });

  it("sem origem deixa só as ligações de número sem nome", () => {
    expect(calls.filter((call) => matchesSource(call, NO_SOURCE))).toEqual([{ sourceLabel: null }]);
  });

  it("a origem que saiu da lista recarregada volta para todas, e o filtro é o que a tela mostra", () => {
    expect(sourceInEffect("Anúncio", ["Site"])).toBe(ALL_SOURCES);
    expect(sourceInEffect("Site", ["Site"])).toBe("Site");
    expect(sourceInEffect(NO_SOURCE, ["Site"])).toBe(NO_SOURCE);
  });

  it("sem nome nenhum na lista, o seletor some e nada fica filtrado", () => {
    expect(sourceInEffect("Anúncio", [])).toBe(ALL_SOURCES);
    expect(sourceInEffect(NO_SOURCE, [])).toBe(ALL_SOURCES);
  });
});
