// O fuso horário é escolhido de uma lista do mundo inteiro, com busca, em vez de digitado: o
// campo de texto livre errava por digitação e por ninguém lembrar que `Lisbon` é `Lisboa` no
// nome IANA. O valor que sobe para o formulário continua sendo o nome IANA — o que estes testes
// travam é isso: o que a pessoa busca ("sao paulo", "lisboa", "GMT-3") chega ao nome certo.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import en from "../i18n/en/common";
import es from "../i18n/es/common";
import { LocaleProvider } from "../i18n/provider";
import ptBR from "../i18n/pt-BR/common";
import { TimezoneField, buildTimezoneOptions, describeTimezone, filterTimezoneOptions, normalizeZoneText } from "./timezone-field";

// Data fixa: o deslocamento sai do horário de verão daquele dia, não do dia em que o teste roda.
const NOW = new Date("2030-05-10T12:00:00Z");
const LOCALES = [["pt-BR", ptBR], ["en", en], ["es", es]] as const;

describe("normalizeZoneText", () => {
  it("ignora acento, caixa e separador, e preserva o sinal do deslocamento", () => {
    expect(normalizeZoneText("São Paulo")).toBe("sao paulo");
    expect(normalizeZoneText("America/Sao_Paulo")).toBe("america sao paulo");
    expect(normalizeZoneText("GMT-3")).toBe("gmt-3");
    expect(normalizeZoneText("GMT+5:30")).toBe("gmt+5 30");
  });
});

describe("describeTimezone", () => {
  it("mostra cidade, região, deslocamento e nome longo — não só o nome IANA", () => {
    const saoPaulo = describeTimezone("America/Sao_Paulo", "pt-BR", NOW);
    expect(saoPaulo?.value).toBe("America/Sao_Paulo");
    expect(saoPaulo?.city).toBe("Sao Paulo");
    expect(saoPaulo?.region).toBe("America");
    expect(saoPaulo?.offset).toBe("GMT-3");
    expect(saoPaulo?.label).toContain("Brasília");
  });

  it("vazio é 'sem padrão', não um fuso", () => {
    expect(describeTimezone("", "pt-BR", NOW)).toBeNull();
    expect(describeTimezone("   ", "pt-BR", NOW)).toBeNull();
  });
});

describe("buildTimezoneOptions", () => {
  it("traz o mundo inteiro, sem repetir, com a América na frente e cada fuso válido no servidor", () => {
    const options = buildTimezoneOptions("pt-BR", NOW);
    const supported = Intl.supportedValuesOf("timeZone");
    expect(options).toHaveLength(supported.length);
    expect(new Set(options.map((option) => option.value)).size).toBe(options.length);
    expect(options.every((option) => supported.includes(option.value))).toBe(true);
    expect(options[0]?.region).toBe("America");
    expect(options.some((option) => option.value === "Europe/Lisbon")).toBe(true);
    expect(options.some((option) => option.value === "Asia/Tokyo")).toBe(true);
  });
});

describe("filterTimezoneOptions", () => {
  const options = buildTimezoneOptions("pt-BR", NOW);
  const regions = ptBR.timezone.regions;
  const values = (query: string): string[] => filterTimezoneOptions(options, query, regions).map((option) => option.value);

  it("acha pelo nome da cidade, sem acento", () => {
    expect(values("sao paulo")).toContain("America/Sao_Paulo");
    expect(values("Tóquio")).toEqual(["Asia/Tokyo"]);
  });

  it("acha pelo nome em português que o IANA guarda em inglês", () => {
    expect(values("lisboa")).toContain("Europe/Lisbon");
    expect(values("Londres")).toContain("Europe/London");
    expect(values("Kolkata")).toContain("Asia/Calcutta");
  });

  it("acha pelo país", () => {
    expect(values("Portugal")).toContain("Europe/Lisbon");
    expect(values("Japão")).toContain("Asia/Tokyo");
  });

  it("acha pelo deslocamento, e o sinal importa", () => {
    const menosTres = filterTimezoneOptions(options, "GMT-3", regions);
    expect(menosTres.map((option) => option.value)).toContain("America/Sao_Paulo");
    expect(menosTres.every((option) => option.offset === "GMT-3")).toBe(true);
    expect(values("GMT-3")).not.toContain("Europe/Moscow");
  });

  it("acha pela região no idioma da tela", () => {
    const europa = filterTimezoneOptions(options, "europa", regions);
    expect(europa.length).toBeGreaterThan(20);
    expect(europa.every((option) => option.region === "Europe")).toBe(true);
  });

  it("consulta vazia devolve a lista inteira; consulta que não bate devolve nada", () => {
    expect(values("   ")).toHaveLength(options.length);
    expect(values("zzz-em-lugar-nenhum")).toEqual([]);
  });
});

describe("TimezoneField", () => {
  it("fechado, mostra o fuso em uso pelo que a pessoa reconhece e diz que abre uma lista", () => {
    const html = renderToStaticMarkup(
      createElement(LocaleProvider, {
        locale: "pt-BR",
        children: createElement(TimezoneField, {
          label: "Fuso",
          hint: "ajuda da tela",
          value: "America/Sao_Paulo",
          onChange: () => {},
        }),
      }),
    );
    expect(html).toContain("Fuso");
    expect(html).toContain("ajuda da tela");
    expect(html).toContain("Sao Paulo");
    expect(html).toContain("GMT-3");
    expect(html).toContain("America/Sao_Paulo");
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('role="listbox"');
  });

  it("sem escolha, convida a escolher e, onde o vazio vale, explica que sem escolha fica o padrão", () => {
    for (const [locale, dict] of LOCALES) {
      const html = renderToStaticMarkup(
        createElement(LocaleProvider, {
          locale,
          children: createElement(TimezoneField, { label: "Fuso", value: "", onChange: () => {}, allowEmpty: true }),
        }),
      );
      expect(html).toContain(dict.timezone.choose);
      expect(html).not.toContain('role="listbox"');
    }
  });
});
