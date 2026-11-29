/**
 * O valor como o banco consegue guardar: em todo texto (valores e chaves), sai o `U+0000` e o
 * surrogate sozinho vira `U+FFFD`. O `jsonb` não aceita nenhum dos dois, e a coluna `text` não
 * aceita o `U+0000`. Nada mais muda: outro caractere de controle, emoji, acento e o texto literal
 * `\u0000` (seis caracteres) passam como vieram. Objeto com `toJSON` (a data) passa pelo `toJSON`,
 * como no `JSON.stringify`. O valor com ciclo volta como veio: ele nem serializa, e quem grava
 * decide o que fazer com isso.
 */
export function storableJson<T>(value: T): T {
  try {
    return clean(value, new Set()) as T;
  } catch (cause) {
    if (cause === CYCLE) return value;
    throw cause;
  }
}

/**
 * O texto JSON que o banco consegue guardar, para o parâmetro que vai a uma coluna `jsonb` já
 * serializado: `JSON.stringify(storableJson(value))`. A limpeza vem antes da serialização porque,
 * depois dela, o `U+0000` e o surrogate sozinho viram escapes (`\u0000`, `\ud800`) que o
 * `storableParam` não tem como distinguir do texto literal, e que o `jsonb` recusa.
 */
export function storableJsonText(value: unknown): string {
  return JSON.stringify(storableJson(value));
}

/**
 * O parâmetro de uma consulta como o banco consegue guardar, antes de ir ao driver (`queryOf`, em
 * `with-org.ts`). O texto passa pela mesma limpeza do `storableJson`. A lista continua lista, limpa
 * item a item, porque o driver a manda como array do Postgres (`text[]`), e não como JSON. Data,
 * bytes, `null`, número e booleano passam como vieram: o driver os converte do jeito dele. Outro
 * objeto vai pelo `storableJson`, e o driver faz o `JSON.stringify` depois.
 */
export function storableParam(value: unknown): unknown {
  if (typeof value === "string") return cleanText(value);
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(storableParam);
  if (value instanceof Date || ArrayBuffer.isView(value)) return value;
  return storableJson(value);
}

const CYCLE = Symbol("cycle");

/** O surrogate sem o par: o alto sem o baixo depois, o baixo sem o alto antes (o mesmo do `toWellFormed`). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * O texto como o banco o guarda e compara: sai o `U+0000` e o surrogate sozinho vira `U+FFFD`. É a
 * limpeza de todo texto do `storableJson` e do `storableParam`.
 */
export function cleanText(text: string): string {
  return text.replaceAll("\u0000", "").replace(LONE_SURROGATE, "\uFFFD");
}

function clean(value: unknown, open: Set<object>): unknown {
  if (typeof value === "string") return cleanText(value);
  if (value === null || typeof value !== "object") return value;
  if (open.has(value)) throw CYCLE;
  open.add(value);
  try {
    if (typeof (value as { toJSON?: unknown }).toJSON === "function") return clean((value as { toJSON: () => unknown }).toJSON(), open);
    if (Array.isArray(value)) return value.map((item) => clean(item, open));
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[cleanText(key)] = clean(item, open);
    return out;
  } finally {
    open.delete(value);
  }
}
