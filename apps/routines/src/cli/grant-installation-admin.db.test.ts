import { randomUUID } from "node:crypto";
import { createAccount, withSystem } from "@deskvoice/core";
import { afterAll, describe, expect, it } from "vitest";
import { openTestDbs } from "../../test/helpers";
import { createOwner } from "./create-owner";
import { EXIT, runGrantAdmin } from "./grant-installation-admin";

const { app, owner } = openTestDbs();
afterAll(async () => {
  await app.close();
  await owner.close();
});

const clock = { now: () => new Date("2026-03-01T15:00:00.000Z") };

async function newOwner(organization: string): Promise<{ email: string }> {
  const email = `dono-${randomUUID()}@example.com`;
  const result = await createOwner(app, { email, name: "Rafa", organization, password: "senha-bem-longa-aqui" });
  if (!result.created) throw new Error("expected the owner to be created");
  return { email };
}

async function run(input: { email: string; organization?: string }): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runGrantAdmin(app, input, { stdout: (text) => void (stdout += text), stderr: (text) => void (stderr += text) }, clock);
  return { code, stdout, stderr };
}

const marked = async (email: string): Promise<boolean> =>
  (await withSystem(app, (q) => q.one<{ marked: boolean }>("select installation_admin_at is not null as marked from accounts where email = $1", [email])))?.marked === true;

describe("grant-installation-admin", () => {
  it("with only --email, shows the account card and exits 5 without granting", async () => {
    const organization = `Clínica ${randomUUID().slice(0, 6)}`;
    const person = await newOwner(organization);
    const result = await run({ email: person.email });
    expect(result.code).toBe(EXIT.confirmationMissing);
    expect(result.code).toBe(5);
    expect(result.stdout).toContain(`Conta ${person.email}`);
    expect(result.stdout).toMatch(/Criada em \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC/);
    expect(result.stdout).toContain(`Veio da organização ${organization}`);
    expect(result.stdout).toContain(`- ${organization}: dono, desde `);
    expect(result.stdout).toContain("--org");
    expect(await marked(person.email)).toBe(false);
  });

  it("with the wrong --org, shows the card, says where the account came from and exits 4 without granting", async () => {
    const organization = `Clínica ${randomUUID().slice(0, 6)}`;
    const person = await newOwner(organization);
    const result = await run({ email: person.email, organization: "Outra Organização" });
    expect(result.code).toBe(4);
    expect(result.stdout).toContain(`Veio da organização ${organization}`);
    expect(result.stderr).toContain(`a conta veio de ${organization}; nada foi alterado`);
    expect(await marked(person.email)).toBe(false);
  });

  it("with the right --org, grants and exits 0; again, exits 3", async () => {
    const organization = `Clínica ${randomUUID().slice(0, 6)}`;
    const person = await newOwner(organization);
    expect(await run({ email: person.email, organization: ` ${organization.toLowerCase()} ` })).toMatchObject({ code: 0, stdout: expect.stringContaining("passou a administrar a instalação") });
    expect(await marked(person.email)).toBe(true);
    expect((await run({ email: person.email, organization })).code).toBe(3);
    expect((await run({ email: person.email })).code).toBe(3);
  });

  it("exits 2 for an e-mail with no account and 6 for an account with no organization, granting nothing", async () => {
    expect((await run({ email: `ninguem-${randomUUID()}@example.com`, organization: "X" })).code).toBe(2);
    expect((await run({ email: `ninguem-${randomUUID()}@example.com` })).code).toBe(2);
    const email = `sem-vinculo-${randomUUID()}@example.com`;
    await withSystem(app, (q) => createAccount(q, { email, passwordHash: "x" }));
    expect((await run({ email, organization: "X" })).code).toBe(6);
    expect((await run({ email })).code).toBe(6);
    expect(await marked(email)).toBe(false);
  });
});
