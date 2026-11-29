// Todo parâmetro de consulta passa pelo `storableParam` (no `queryOf` de `with-org.ts`): o texto
// com `U+0000`, que a coluna `text` recusa, chega sem ele, e a escrita não cai.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { enqueueTask, failTask } from "./queue";
import { withOrg, withSystem } from "./with-org";

const { app, owner } = openTestDbs();
let org: string;

// A fila é uma só para o banco inteiro, e outro arquivo deixa tarefas em anos anteriores, que o
// `claimTask` pegaria antes desta. Por isso a tarefa daqui passa a `running` pelo id, como o
// `claimTask` faria. Ela vive em 2005, e as sobras de execuções anteriores são apagadas antes.
const t0 = new Date("2005-01-01T00:00:00Z");

beforeAll(async () => {
  org = await createOrganization(app, "storable param");
});
beforeEach(async () => {
  await owner.pool.query("delete from tasks where run_at >= '2005-01-01Z' and run_at < '2006-01-01Z'");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

const agentWith = (name: string, vocabulary: string[]) =>
  withOrg(app, org, async (q) => (await q.one<{ id: string }>("insert into agents (organization_id, name, engine, vocabulary) values ($1, $2, 'simulated', $3) returning id", [org, name, vocabulary]))?.id as string);
const agentRow = (id: string) =>
  withOrg(app, org, (q) => q.one<{ name: string; vocabulary: string[]; n: number }>("select name, vocabulary, array_length(vocabulary, 1) as n from agents where id = $1", [id]));

describe("o parâmetro que o banco não guarda", () => {
  it("a tarefa cujo erro tem U+0000 volta para queued, com o last_error sem o nulo", async () => {
    const id = await withOrg(app, org, (q) => enqueueTask(q, { kind: "storable", payload: {}, runAt: t0 }));
    await owner.pool.query("update tasks set status = 'running', attempts = attempts + 1 where id = $1 and status = 'queued'", [id]);
    expect(await failTask(app, id, "HTTP 502: corpo\u0000 do provedor", t0)).toMatchObject({ status: "queued" });
    const row = (await owner.pool.query("select status, attempts, last_error from tasks where id = $1", [id])).rows[0];
    expect(row).toEqual({ status: "queued", attempts: 1, last_error: "HTTP 502: corpo do provedor" });
  });

  it("a lista com U+0000 num item continua lista (text[]), com cada item limpo e na mesma ordem", async () => {
    const id = await agentWith("Vocabulário", ["Ana\u0000 Lima", "DeskVoice", "\u0000"]);
    expect(await agentRow(id)).toEqual({ name: "Vocabulário", vocabulary: ["Ana Lima", "DeskVoice", ""], n: 3 });
  });

  it("o texto literal \\u0000 (seis caracteres), o acento e o emoji passam intactos, na coluna text e no text[]", async () => {
    const literal = "antes \\u0000 depois, ação 🎉";
    // A barra, o u e os quatro zeros: seis caracteres de texto, e nenhum nulo de verdade.
    expect([...literal.slice(6, 12)]).toEqual(["\\", "u", "0", "0", "0", "0"]);
    const id = await agentWith(literal, [literal]);
    expect(await agentRow(id)).toEqual({ name: literal, vocabulary: [literal], n: 1 });
  });

  it("o surrogate sozinho vira U+FFFD, e o par de emoji fica", async () => {
    const id = await agentWith("meio \uD83C e par 🎉", []);
    expect((await agentRow(id))?.name).toBe("meio � e par 🎉");
  });

  it("o objeto vai ao jsonb limpo, e data, número, booleano e null passam como vieram", async () => {
    const at = new Date("2005-06-07T08:09:10.123Z");
    const row = await withSystem(app, (q) =>
      q.one<{ payload: unknown; at: Date; n: number; b: boolean; nothing: null }>("select $1::jsonb as payload, $2::timestamptz as at, $3::int as n, $4::boolean as b, $5::text as nothing", [
        { motivo: "fim\u0000.", "chave\u0000": [1, "x\u0000"], at },
        at,
        42,
        true,
        null,
      ]),
    );
    expect(row).toEqual({ payload: { motivo: "fim.", chave: [1, "x"], at: at.toISOString() }, at, n: 42, b: true, nothing: null });
  });

  it("o jsonb que vai já serializado (storableJsonText): sai o nulo, o surrogate sozinho vira U+FFFD e o literal \\u0000 fica", async () => {
    const payload = { nota: "corpo\u0000 do provedor\uD83D", literal: "\\u0000", "chave\u0000": 1 };
    const id = await withOrg(app, org, (q) => enqueueTask(q, { kind: "storable", payload, runAt: t0 }));
    const row = (await owner.pool.query("select payload from tasks where id = $1", [id])).rows[0];
    expect(row).toEqual({ payload: { nota: "corpo do provedor\uFFFD", literal: "\\u0000", chave: 1 } });
  });

  it("o valor de where segue casando a linha certa: o texto limpo só muda onde havia o nulo", async () => {
    const id = await agentWith("Recepção da tarde", []);
    const other = await agentWith("Recepção da manhã", []);
    const found = await withOrg(app, org, (q) => q.many<{ id: string }>("select id from agents where name = $1 and id = any($2::uuid[])", ["Recepção da tarde", [id, other]]));
    expect(found.map((row) => row.id)).toEqual([id]);
  });
});
