"use client";

import { CaretDown, Check } from "@phosphor-icons/react";
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import en from "../i18n/en/common";
import es from "../i18n/es/common";
import ptBR from "../i18n/pt-BR/common";
import { fill, type Locale } from "../i18n/locales";
import { useDict, useLocale } from "../i18n/provider";
import { TextInput } from "./kit";

/**
 * O fuso horário é guardado como nome IANA (`America/Sao_Paulo`), mas ninguém deveria ter de
 * decorá-lo: este campo abre a lista do mundo, com busca por cidade, região, apelido em
 * português ou deslocamento (`GMT-3`), e a escolha é um clique. O valor que sobe para o
 * formulário continua sendo o nome IANA.
 */
export interface TimezoneOption {
  /** O que o servidor guarda e valida (`isKnownTimeZone`): o nome IANA. */
  value: string;
  /** O último pedaço do nome, com espaço no lugar do `_`: `America/Sao_Paulo` vira `Sao Paulo`. */
  city: string;
  /** O prefixo do nome IANA: `America`, `Europe`. */
  region: string;
  /** O deslocamento de agora como a pessoa lê: `GMT-3`. */
  offset: string;
  /** O nome longo no idioma da tela: `Horário Padrão de Brasília`. */
  label: string;
  /** Tudo que a busca aceita, já normalizado. */
  search: string;
}

/** Ordem dos grupos: a América primeiro (o painel é lido no Brasil), depois o resto do mundo. */
const REGION_ORDER = ["America", "Europe", "Africa", "Asia", "Australia", "Pacific", "Atlantic", "Indian", "Antarctica", "Arctic"];

/**
 * Apelidos que a pessoa digita no idioma dela e o IANA guarda em inglês: `Europe/Lisbon` é
 * `Lisbon` no nome, mas ninguém procura por Lisbon. Também entram os países: "Portugal".
 */
const ALIASES: Readonly<Record<string, readonly string[]>> = {
  "Europe/Lisbon": ["Lisboa", "Portugal"],
  "Europe/London": ["Londres", "Inglaterra", "Reino Unido"],
  "Europe/Dublin": ["Irlanda"],
  "Europe/Paris": ["França"],
  "Europe/Madrid": ["Madri", "Espanha"],
  "Europe/Rome": ["Roma", "Itália"],
  "Europe/Berlin": ["Berlim", "Alemanha"],
  "Europe/Vienna": ["Viena", "Áustria"],
  "Europe/Zurich": ["Zurique", "Suíça"],
  "Europe/Amsterdam": ["Holanda", "Países Baixos"],
  "Europe/Brussels": ["Bruxelas", "Bélgica"],
  "Europe/Copenhagen": ["Copenhague", "Dinamarca"],
  "Europe/Stockholm": ["Estocolmo", "Suécia"],
  "Europe/Oslo": ["Noruega"],
  "Europe/Helsinki": ["Helsinque", "Finlândia"],
  "Europe/Warsaw": ["Varsóvia", "Polônia"],
  "Europe/Prague": ["Praga", "República Tcheca"],
  "Europe/Budapest": ["Budapeste", "Hungria"],
  "Europe/Athens": ["Atenas", "Grécia"],
  "Europe/Bucharest": ["Bucareste", "Romênia"],
  "Europe/Istanbul": ["Istambul", "Turquia"],
  "Europe/Moscow": ["Moscou", "Rússia"],
  "Europe/Kiev": ["Kiev", "Kyiv", "Ucrânia"],
  "Europe/Belgrade": ["Belgrado", "Sérvia"],
  "America/New_York": ["Nova York", "Nova Iorque", "Estados Unidos", "EUA"],
  "America/Chicago": ["Estados Unidos", "EUA"],
  "America/Los_Angeles": ["Estados Unidos", "EUA"],
  "America/Toronto": ["Canadá"],
  "America/Vancouver": ["Canadá"],
  "America/Mexico_City": ["Cidade do México", "México"],
  "America/Bogota": ["Bogotá", "Colômbia"],
  "America/Lima": ["Peru"],
  "America/Santiago": ["Chile"],
  "America/Buenos_Aires": ["Buenos Aires", "Argentina"],
  "America/Montevideo": ["Montevidéu", "Uruguai"],
  "America/Asuncion": ["Assunção", "Paraguai"],
  "America/La_Paz": ["Bolívia"],
  "America/Caracas": ["Venezuela"],
  "America/Havana": ["Cuba"],
  "America/Sao_Paulo": ["Brasil", "Brasília", "Rio de Janeiro"],
  "America/Manaus": ["Amazonas"],
  "Asia/Tokyo": ["Tóquio", "Japão"],
  "Asia/Shanghai": ["Xangai", "China"],
  "Asia/Hong_Kong": ["Hong Kong"],
  "Asia/Singapore": ["Singapura"],
  "Asia/Seoul": ["Seul", "Coreia do Sul"],
  "Asia/Bangkok": ["Tailândia"],
  "Asia/Dubai": ["Dubai", "Emirados Árabes"],
  "Asia/Jerusalem": ["Jerusalém", "Israel"],
  "Asia/Calcutta": ["Calcutá", "Kolkata", "Índia"],
  "Asia/Dhaka": ["Bangladesh"],
  "Asia/Karachi": ["Paquistão"],
  "Asia/Manila": ["Filipinas"],
  "Asia/Jakarta": ["Indonésia"],
  "Asia/Saigon": ["Ho Chi Minh", "Ho Chi Minh City", "Vietnã"],
  "Africa/Cairo": ["Cairo", "Egito"],
  "Africa/Lagos": ["Nigéria"],
  "Africa/Johannesburg": ["Joanesburgo", "África do Sul"],
  "Africa/Nairobi": ["Nairóbi", "Quênia"],
  "Africa/Casablanca": ["Marrocos"],
  "Africa/Luanda": ["Angola"],
  "Africa/Maputo": ["Moçambique"],
  "Africa/Tunis": ["Túnis", "Tunísia"],
  "Africa/Algiers": ["Argel", "Argélia"],
  "Africa/Dakar": ["Dacar", "Senegal"],
  "Africa/Addis_Ababa": ["Adis Abeba", "Etiópia"],
  "Australia/Sydney": ["Austrália"],
  "Australia/Melbourne": ["Austrália"],
  "Pacific/Auckland": ["Nova Zelândia"],
  "Pacific/Honolulu": ["Havaí"],
  "Pacific/Fiji": ["Fiji", "Ilhas Fiji"],
};

/**
 * Minúsculas e sem acento: `São Paulo`, `sao_paulo` e `SAO PAULO` casam entre si. O sinal de
 * `+`/`-` fica: sem ele, `GMT-3` acharia também `GMT+3`.
 */
export function normalizeZoneText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9+-]+/g, " ")
    .trim();
}

function zoneNamePart(locale: Locale, timeZone: string, style: "shortOffset" | "long", now: Date): string {
  try {
    const parts = new Intl.DateTimeFormat(locale, { timeZone, timeZoneName: style }).formatToParts(now);
    return parts.find((part) => part.type === "timeZoneName")?.value ?? "";
  } catch {
    // Fuso desconhecido: o servidor recusa de qualquer forma; a tela só não quebra.
    return "";
  }
}

/** Um fuso só: o que o campo mostra fechado e o que cada linha da lista usa. */
export function describeTimezone(value: string, locale: Locale, now: Date = new Date()): TimezoneOption | null {
  const zone = value.trim();
  if (zone === "") return null;
  const slash = zone.indexOf("/");
  const region = slash === -1 ? "" : zone.slice(0, slash);
  const city = (zone.split("/").pop() ?? zone).replaceAll("_", " ");
  const offset = zoneNamePart(locale, zone, "shortOffset", now);
  const label = zoneNamePart(locale, zone, "long", now);
  const aliases = ALIASES[zone] ?? [];
  return {
    value: zone,
    city,
    region,
    offset,
    label,
    // "UTC-3" anda junto com "GMT-3": quem busca por UTC acha também.
    search: normalizeZoneText([zone, city, region, offset, offset.replace("GMT", "UTC"), ...aliases].join(" ")),
  };
}

/** A lista inteira do mundo, agrupada por região e em ordem de cidade dentro do grupo. */
export function buildTimezoneOptions(locale: Locale, now: Date): TimezoneOption[] {
  const options: TimezoneOption[] = [];
  for (const zone of Intl.supportedValuesOf("timeZone")) {
    const option = describeTimezone(zone, locale, now);
    if (option) options.push(option);
  }
  const regionIndex = (region: string): number => {
    const index = REGION_ORDER.indexOf(region);
    return index === -1 ? REGION_ORDER.length : index;
  };
  return options.sort((a, b) => regionIndex(a.region) - regionIndex(b.region) || a.city.localeCompare(b.city));
}

const listCache = new Map<Locale, TimezoneOption[]>();

/** A lista inteira daquele idioma, montada uma vez por sessão (418 fusos, ~85 ms). */
export function timezoneOptions(locale: Locale): TimezoneOption[] {
  const cached = listCache.get(locale);
  if (cached) return cached;
  const built = buildTimezoneOptions(locale, new Date());
  listCache.set(locale, built);
  return built;
}

/** Filtra a lista: cada palavra digitada precisa aparecer em algum lugar da opção. */
export function filterTimezoneOptions(
  options: readonly TimezoneOption[],
  query: string,
  regionNames: Readonly<Record<string, string>> = {},
): TimezoneOption[] {
  const words = normalizeZoneText(query).split(" ").filter((word) => word !== "");
  if (words.length === 0) return [...options];
  const translated = new Map<string, string>();
  for (const option of options) {
    if (!translated.has(option.region)) translated.set(option.region, normalizeZoneText(regionNames[option.region] ?? ""));
  }
  return options.filter((option) => {
    const haystack = `${option.search} ${translated.get(option.region) ?? ""}`;
    return words.every((word) => haystack.includes(word));
  });
}

/** A opção sentinela do "sem padrão": o valor vazio, que o formulário grava como `null`. */
const NO_DEFAULT: TimezoneOption = { value: "", city: "", region: "", offset: "", label: "", search: "" };

/**
 * O campo em si: rótulo, o botão que abre a lista, a lista com busca e o texto de ajuda. Não usa
 * o `Field` de propósito — ele embrulha tudo num `<label>`, e um seletor com busca dentro de um
 * `<label>` deixa o clique no rótulo abrir a lista e confunde leitor de tela.
 */
export function TimezoneField({
  label,
  hint,
  value,
  onChange,
  allowEmpty = false,
  className = "",
}: {
  label: string;
  /** O texto de ajuda da tela (já traduzido por ela). */
  hint?: ReactNode;
  /** O nome IANA em uso; `""` quando não há padrão. */
  value: string;
  onChange(next: string): void;
  /** `true` quando o vazio significa "sem padrão" (padrões das organizações novas). */
  allowEmpty?: boolean;
  /** Largura do bloco, quando a tela limita o campo (o resto do formulário já tem a sua). */
  className?: string;
}) {
  const dict = useDict(ptBR, en, es);
  const t = dict.timezone;
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const labelId = useId();
  const listId = useId();

  const current = useMemo(() => describeTimezone(value, locale), [value, locale]);
  const options = useMemo(() => (open ? timezoneOptions(locale) : []), [open, locale]);
  const filtered = useMemo(() => filterTimezoneOptions(options, query, t.regions), [options, query, t.regions]);
  const rows = useMemo(
    () => (allowEmpty && query.trim() === "" ? [NO_DEFAULT, ...filtered] : filtered),
    [allowEmpty, query, filtered],
  );

  const close = (refocus: boolean): void => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus();
  };

  const choose = (next: string): void => {
    onChange(next);
    close(true);
  };

  const openList = (): void => {
    setQuery("");
    setActive(0);
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    searchRef.current?.focus();
    const onPointerDown = (event: PointerEvent): void => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(index + 1, Math.max(rows.length - 1, 0)));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const row = rows[Math.min(active, rows.length - 1)];
      if (row) choose(row.value);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close(true);
    }
  };

  /** O fuso do computador de quem está configurando: o palpite certo em quase toda instalação. */
  const pickMine = (): void => {
    const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (mine && Intl.supportedValuesOf("timeZone").includes(mine)) choose(mine);
  };

  const regions = t.regions as Readonly<Record<string, string>>;

  return (
    <div ref={rootRef} className={`grid content-start gap-1.5 ${className}`}>
      <span id={labelId} className="text-[0.87rem] font-bold">
        {label}
      </span>
      <div className="relative">
        <button
          ref={triggerRef}
          type="button"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-labelledby={labelId}
          onClick={() => (open ? close(false) : openList())}
          className="flex h-10 w-full cursor-pointer items-center justify-between gap-2 rounded-xs border border-line-strong bg-surface px-3 text-left text-ink transition-colors duration-[120ms] ease-out hover:border-muted focus:border-accent disabled:cursor-default disabled:bg-sunken disabled:text-muted"
        >
          <span className="flex min-w-0 items-baseline gap-2">
            {current ? (
              <>
                <span className="truncate font-bold">{current.city}</span>
                <span className="data shrink-0 text-muted">{current.offset}</span>
                <span className="data hidden truncate text-muted sm:inline">{current.value}</span>
              </>
            ) : (
              <span className="truncate text-muted">{t.choose}</span>
            )}
          </span>
          <CaretDown
            size={16}
            aria-hidden
            className={`shrink-0 text-muted transition-transform duration-[120ms] ease-out ${open ? "rotate-180" : ""}`}
          />
        </button>
        {open ? (
          <div className="absolute left-0 z-30 mt-1 w-[min(32rem,calc(100vw-2rem))] rounded-md border border-line bg-surface p-2 shadow-md">
            <TextInput
              ref={searchRef}
              type="search"
              autoComplete="off"
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={rows.length > 0 ? `${listId}-${active}` : undefined}
              aria-label={t.search}
              placeholder={t.searchPlaceholder}
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKeyDown}
            />
            <div id={listId} role="listbox" aria-labelledby={labelId} className="mt-2 max-h-72 overflow-y-auto">
              {rows.map((row, index) => {
                const previous = rows[index - 1];
                const newRegion = row.region !== "" && previous?.region !== row.region;
                return (
                  <Fragment key={row.value || "sem-padrao"}>
                    {newRegion ? (
                      <div role="presentation" className="px-2 pb-1 pt-2 text-[0.8rem] font-bold text-muted">
                        {regions[row.region] ?? row.region}
                      </div>
                    ) : null}
                    <div
                      id={`${listId}-${index}`}
                      role="option"
                      aria-selected={row.value === value}
                      onMouseMove={() => setActive(index)}
                      onClick={() => choose(row.value)}
                      className={`flex cursor-pointer items-center justify-between gap-2 rounded-xs px-2 py-1.5 ${
                        index === active ? "bg-accent-soft" : ""
                      }`}
                    >
                      {row.value === "" ? (
                        <span className="truncate">{t.noDefault}</span>
                      ) : (
                        <span className="grid min-w-0 gap-0.5">
                          <span className="flex items-baseline gap-2">
                            <span className="truncate font-bold">{row.city}</span>
                            <span className="data shrink-0 text-muted">{row.offset}</span>
                          </span>
                          <span className="truncate text-[0.8rem] text-muted">
                            {row.value} · {row.label}
                          </span>
                        </span>
                      )}
                      {row.value === value ? <Check size={16} weight="bold" aria-hidden className="shrink-0 text-accent" /> : null}
                    </div>
                  </Fragment>
                );
              })}
            </div>
            {rows.length === 0 ? (
              <p className="px-2 py-3 text-[0.87rem] text-muted">{fill(t.noMatch, { query })}</p>
            ) : null}
            <div className="mt-2 border-t border-line pt-2">
              <button
                type="button"
                onClick={pickMine}
                className="cursor-pointer px-2 text-[0.87rem] font-bold text-accent hover:underline"
              >
                {t.useMine}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {hint ? <span className="text-[0.87rem] text-muted">{hint}</span> : null}
    </div>
  );
}
