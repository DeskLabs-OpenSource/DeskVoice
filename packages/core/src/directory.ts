import { z } from "zod";
import { toE164 } from "./phone";
import type { OrgQuery } from "./types";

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
const searchable = fold("name || ' ' || category || ' ' || keywords || ' ' || description");

export async function searchDirectory(q: OrgQuery, term: string, city: string, state: string): Promise<DirectoryResult[]> {
  return q.many<DirectoryResult>(
    `select ${fields} from directory_entries
     where published and state = $1 and ${fold("city")} = $2 and strpos(${searchable}, $3) > 0
     order by name, id limit 5`,
    [state, normalized(city), normalized(term)],
  );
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
