import { z } from "zod";
import { toE164 } from "./phone";
import type { OrgQuery } from "./types";
import { checkVocabulary, VOCABULARY_MAX_TERMS } from "./vocabulary";

export const STATES = ["AC", "AL", "AP", "AM", "BA", "CE", "DF", "ES", "GO", "MA", "MT", "MS", "MG", "PA", "PB", "PR", "PE", "PI", "RJ", "RN", "RS", "RO", "RR", "SC", "SP", "SE", "TO"] as const;
export type DirectoryState = (typeof STATES)[number];
export const DIRECTORY_STATE_NAMES: Record<DirectoryState, string> = {
  AC: "Acre", AL: "Alagoas", AP: "Amapá", AM: "Amazonas", BA: "Bahia", CE: "Ceará",
  DF: "Distrito Federal", ES: "Espírito Santo", GO: "Goiás", MA: "Maranhão", MT: "Mato Grosso",
  MS: "Mato Grosso do Sul", MG: "Minas Gerais", PA: "Pará", PB: "Paraíba", PR: "Paraná",
  PE: "Pernambuco", PI: "Piauí", RJ: "Rio de Janeiro", RN: "Rio Grande do Norte",
  RS: "Rio Grande do Sul", RO: "Rondônia", RR: "Roraima", SC: "Santa Catarina",
  SP: "São Paulo", SE: "Sergipe", TO: "Tocantins",
};

const normalize = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "")
  .toLowerCase().trim().replace(/\s+/g, " ").replace(/^estado d[aeo] /, "");
const stateAliases = new Map<string, DirectoryState>();
for (const state of STATES) {
  stateAliases.set(normalize(state), state);
  stateAliases.set(normalize(DIRECTORY_STATE_NAMES[state]), state);
}

export function directoryState(value: string): DirectoryState | undefined {
  return stateAliases.get(normalize(value.replace(/[.!?;,]+$/g, "").trim()));
}

export const DIRECTORY_DESCRIPTION_MAX = 500;
const required = (max: number) => z.string().trim().min(1).max(max);
export const directoryEntry = z.object({
  name: required(150),
  category: required(100),
  city: required(100),
  state: z.enum(STATES),
  phone: required(30),
  address: z.string().trim().max(250),
  keywords: z.string().trim().max(250),
  description: z.string().trim().max(DIRECTORY_DESCRIPTION_MAX).optional(),
  source: required(300),
  published: z.boolean(),
}).refine((entry) => toE164(entry.phone) !== null, { path: ["phone"], message: "Informe um telefone válido com DDD." });

export type DirectoryInput = z.infer<typeof directoryEntry>;
export type DirectoryEntry = Omit<DirectoryInput, "description"> & { id: string; description: string };
export type DirectoryResult = Omit<DirectoryEntry, "source" | "published" | "keywords">;

const normalized = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
// A expressão é fixa, nunca construída com conteúdo do usuário. strpos trata % e _ como texto.
const fold = (column: string) => `translate(lower(${column}), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc')`;
const fields = "id, name, category, city, state, phone_e164 as phone, address, description";
const compactSql = (expression: string) => `regexp_replace(${expression}, '[^a-z0-9]+', '', 'g')`;
const searchable = fold("name || ' ' || category || ' ' || keywords || ' ' || description");

export async function searchDirectory(q: OrgQuery, term: string, city: string, state: string): Promise<DirectoryResult[]> {
  return q.many<DirectoryResult>(
    `select ${fields} from directory_entries
     where published and state = $1
       and (${fold("city")} = $2 or (${compactSql("$2")} <> '' and ${compactSql(fold("city"))} = ${compactSql("$2")}))
       and (strpos(${searchable}, $3) > 0 or (char_length(${compactSql("$3")}) >= 2 and ${compactSql(fold("name"))} = ${compactSql("$3")}))
     order by name, id limit 5`,
    [state, normalized(city), normalized(term)],
  );
}

export type DirectoryRecovery =
  | { kind: "confirm_city"; city: string }
  | { kind: "confirm_business"; choices: { name: string; category: string }[] }
  | { kind: "repeat_city" | "repeat_term" };

const compact = (value: string) => normalized(value).replace(/[^a-z0-9]+/g, "");
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(
      row[j - 1]! + 1, previous[j]! + 1, previous[j - 1]! + Number(a[i - 1] !== b[j - 1]),
    );
    previous = row;
  }
  return previous[b.length]!;
}
function nearCity(spoken: string, city: string): number {
  const a = compact(spoken), b = compact(city);
  if (a.length < 4 || b.length < 4) return 0;
  const score = 1 - distance(a, b) / Math.max(a.length, b.length);
  const first = normalized(spoken).split(/\s+/)[0];
  const firstCity = normalized(city).split(/\s+/)[0];
  return score >= 0.8 || (first && first === firstCity && score >= 0.65) ? score : 0;
}

/** Só sugere cadastros publicados, da organização atual e do estado informado.
 * Nunca inclui telefone/endereço na sugestão: a pessoa precisa confirmar antes da nova consulta. */
export async function recoverDirectorySearch(q: OrgQuery, city: string, state: string): Promise<DirectoryRecovery | undefined> {
  const cities = await q.many<{ city: string }>(
    "select distinct city from directory_entries where published and state = $1 order by city limit 1000", [state],
  );
  if (!cities.length) return undefined;
  const exact = cities.find(row => compact(row.city) === compact(city));
  if (!exact) {
    const ranked = cities.map(row => ({ city: row.city, score: nearCity(city, row.city) }))
      .filter(row => row.score > 0).sort((a, b) => b.score - a.score);
    const best = ranked[0];
    if (best && (!ranked[1] || best.score - ranked[1].score >= 0.1)) return { kind: "confirm_city", city: best.city };
    return { kind: "repeat_city" };
  }
  const businesses = await q.many<{ name: string; category: string }>(
    `select distinct name, category from directory_entries
     where published and state = $1 and ${compactSql(fold("city"))} = ${compactSql("$2")}
     order by name, category limit 4`, [state, normalized(exact.city)],
  );
  // Com poucos cadastros, ofereça os nomes explicitamente para confirmação.
  // Não afirme que são resultados do termo errado nem revele seus contatos.
  if (businesses.length > 0 && businesses.length <= 3) return { kind: "confirm_business", choices: businesses };
  return { kind: "repeat_term" };
}

/** Palavras comerciais públicas e limitadas ao guia da organização (sem contatos ou endereços). */
export async function directoryVocabulary(q: OrgQuery): Promise<string[]> {
  const rows = await q.many<{ name: string; category: string; city: string }>(
    "select distinct name, category, city from directory_entries where published order by name, category, city limit 50",
  );
  return rows.flatMap(row => [row.name, row.city, row.category]);
}

export function mergeDirectoryVocabulary(manual: readonly string[], directory: readonly string[]): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...manual, ...directory]) {
    const result = checkVocabulary([raw]);
    if (!result.ok) continue;
    const term = result.terms[0]!;
    const key = normalized(term);
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
    if (terms.length >= VOCABULARY_MAX_TERMS) break;
  }
  return terms;
}

export async function listDirectory(q: OrgQuery, term: string, page: number): Promise<DirectoryEntry[]> {
  return q.many<DirectoryEntry>(
    `select ${fields}, keywords, source, published from directory_entries
     where strpos(${fold("name || ' ' || category || ' ' || city || ' ' || state || ' ' || keywords || ' ' || description")}, $1) > 0 or $1 = ''
     order by name, id limit 51 offset $2`, [normalized(term), page * 50],
  );
}

export async function saveDirectoryEntry(q: OrgQuery, input: DirectoryInput, id?: string): Promise<DirectoryEntry | null> {
  const data = directoryEntry.parse(input);
  const values = [data.name, data.category, data.city, data.state, toE164(data.phone), data.address, data.keywords, data.source, data.published];
  if (id) return q.one<DirectoryEntry>(
    `update directory_entries set name=$1, category=$2, city=$3, state=$4, phone_e164=$5, address=$6, keywords=$7, source=$8, published=$9, description=coalesce($10, description)
     where id=$11 returning ${fields}, keywords, source, published`, [...values, data.description ?? null, id],
  );
  return q.one<DirectoryEntry>(
    `insert into directory_entries (name, category, city, state, phone_e164, address, keywords, source, published, description, organization_id)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning ${fields}, keywords, source, published`, [...values, data.description ?? "", q.organizationId],
  );
}

export async function deleteDirectoryEntry(q: OrgQuery, id: string): Promise<boolean> {
  return (await q.exec("delete from directory_entries where id = $1", [id])) === 1;
}
