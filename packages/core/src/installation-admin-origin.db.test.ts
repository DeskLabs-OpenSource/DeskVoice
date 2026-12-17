import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { createAccount, createMember, describeAccountForGrant, grantInstallationAdmin, grantInstallationAdminBy, isInstallationAdmin } from "./accounts";
import { acceptInvite } from "./invites";
import { hashToken } from "./password";
import type { Db } from "./types";
import { withOrg, withSystem } from "./with-org";

// Dar a marca de quem administra a instalação confere a organização de origem da conta: a do vínculo
// `member` mais antigo. Só o nome dela vale, sem os espaços das pontas e sem diferença de maiúsculas.

const { app, owner } = openTestDbs();
const now = new Date("2026-03-01T15:00:00.000Z");
const later = new Date(now.getTime() + 7 * 86_400_000);
afterAll(async () => {
  await app.close();
  await owner.close();
});

const id = randomUUID().slice(0, 8);
const nameA = `Origem A ${id}`;
const nameB = `Origem B ${id}`;
let orgA: string;
let orgB: string;
/** Quem dá a marca pela tela: uma conta qualquer (a rota é que confere se ela administra). */
let actor: string;
const ownerOf = new Map<string, string>();

beforeAll(async () => {
  orgA = await createOrganization(app, nameA);
  orgB = await createOrganization(app, nameB);
  for (const org of [orgA, orgB]) {
    const created = await withSystem(app, (q) => createMember(q, { organizationId: org, email: `dono-${randomUUID()}@example.test`, name: "Dono", passwordHash: "x", role: "owner" }));
    if (!created) throw new Error("owner not created");
    ownerOf.set(org, created.userId);
    if (org === orgB) actor = created.accountId;
  }
});

async function invite(organizationId: string, email: string): Promise<string> {
  const token = `token-${randomUUID()}`;
  await withOrg(app, organizationId, (q) =>
    q.exec("insert into invites (organization_id, email, name, role, token_hash, expires_at, created_by) values ($1, $2, 'Convidada', 'operator', $3, $4, $5)", [
      organizationId,
      email,
      hashToken(token),
      later,
      ownerOf.get(organizationId),
    ]),
  );
  return token;
}

/** A conta nasce pelo convite de `organizationId` (o caminho da conta nova no aceite). */
async function accountByInvite(organizationId: string): Promise<{ email: string; accountId: string }> {
  const email = `pessoa-${randomUUID()}@example.test`;
  const result = await acceptInvite(app, await invite(organizationId, email), { account: "new", name: "Pessoa", passwordHash: "senha" }, now);
  if (!result.ok) throw new Error(result.reason);
  return { email, accountId: result.accountId };
}

const textVerify = async (password: string, stored: string): Promise<boolean> => password === stored;

const marked = async (accountId: string): Promise<boolean> =>
  (await owner.pool.query<{ marked: boolean }>("select installation_admin_at is not null as marked from accounts where id = $1", [accountId])).rows[0]?.marked === true;
const grantEvents = async (accountId: string) =>
  (await owner.pool.query("select kind, actor_account_id, organization_id, payload from installation_events where kind = 'installation_admin_granted' and payload->>'account_id' = $1", [accountId])).rows;

/** Os dois caminhos da marca: o comando (saída de emergência) e a tela, com a mesma regra. */
const paths: Array<{ name: string; grant: (db: Db, email: string, organization: string) => Promise<{ ok: boolean; reason?: string; origin?: { name: string } }> }> = [
  {
    name: "command",
    grant: async (db, email, organization) => {
      const result = await grantInstallationAdmin(db, email, organization, now);
      if (result.granted) return { ok: true };
      const { granted: _granted, ...refusal } = result;
      return { ok: false, ...refusal };
    },
  },
  { name: "panel", grant: (db, email, organization) => grantInstallationAdminBy(db, actor, email, organization, now) },
];

describe.each(paths)("grant through the $name path checks the origin organization", ({ name, grant }) => {
  it("1. an account that came from organization A is refused with A's name when the giver types B, and nothing is recorded", async () => {
    const taken = await accountByInvite(orgA);
    expect(await grant(app, taken.email, nameB)).toEqual({ ok: false, reason: "organization_mismatch", origin: { name: nameA } });
    expect(await marked(taken.accountId)).toBe(false);
    expect(await isInstallationAdmin(app, taken.accountId)).toBe(false);
    expect(await grantEvents(taken.accountId)).toEqual([]);
  });

  it("2. an account from A that later joined B through B's invite: B is refused, only A grants", async () => {
    const person = await accountByInvite(orgA);
    const joined = await acceptInvite(app, await invite(orgB, person.email), { account: "existing", name: "Pessoa", password: "senha", verify: textVerify }, now);
    expect(joined).toMatchObject({ ok: true, organizationId: orgB });
    const card = await describeAccountForGrant(app, person.email);
    expect(card?.organizations.map((org) => org.name)).toEqual([nameA, nameB]);

    expect(await grant(app, person.email, nameB)).toEqual({ ok: false, reason: "organization_mismatch", origin: { name: nameA } });
    expect(await marked(person.accountId)).toBe(false);
    expect(await grant(app, person.email, nameA)).toEqual(expect.objectContaining({ ok: true }));
    expect(await marked(person.accountId)).toBe(true);
  });

  it("3. when the name matches, the mark is recorded with the origin organization in the payload and in the event's column", async () => {
    const person = await accountByInvite(orgA);
    expect(await grant(app, person.email, nameA)).toEqual(expect.objectContaining({ ok: true }));
    expect(await marked(person.accountId)).toBe(true);
    expect(await grantEvents(person.accountId)).toEqual([
      {
        kind: "installation_admin_granted",
        actor_account_id: name === "panel" ? actor : null,
        organization_id: orgA,
        payload: { account_id: person.accountId, source: name, origin_organization_id: orgA },
      },
    ]);
  });

  it("4. the comparison trims the edges and ignores case", async () => {
    const person = await accountByInvite(orgA);
    expect(await grant(app, person.email, `  ${nameA.toUpperCase()}  `)).toEqual(expect.objectContaining({ ok: true }));
    expect(await marked(person.accountId)).toBe(true);
  });

  it("5. an account with no organization link is refused with no_organization and stays without the mark", async () => {
    const email = `sem-vinculo-${randomUUID()}@example.test`;
    const accountId = await withSystem(app, (q) => createAccount(q, { email, passwordHash: "x" }));
    if (!accountId) throw new Error("account not created");
    expect(await grant(app, email, nameA)).toEqual({ ok: false, reason: "no_organization" });
    expect(await marked(accountId)).toBe(false);
    expect(await grantEvents(accountId)).toEqual([]);
  });

  it("6. already_granted still comes before the organization check", async () => {
    const person = await accountByInvite(orgA);
    expect(await grant(app, person.email, nameA)).toEqual(expect.objectContaining({ ok: true }));
    expect(await grant(app, person.email, "qualquer nome")).toEqual({ ok: false, reason: "already_granted" });
    expect(await grant(app, person.email, nameA)).toEqual({ ok: false, reason: "already_granted" });
    expect(await grantEvents(person.accountId)).toHaveLength(1);
  });

  it("an e-mail with no account is email_not_found", async () => {
    expect(await grant(app, `ninguem-${randomUUID()}@example.test`, nameA)).toEqual({ ok: false, reason: "email_not_found" });
  });
});

describe("describeAccountForGrant (the account card)", () => {
  it("shows when the account was created, its origin and its organizations in order, a disabled link included", async () => {
    const person = await accountByInvite(orgA);
    await acceptInvite(app, await invite(orgB, person.email), { account: "existing", name: "Pessoa", password: "senha", verify: textVerify }, now);
    // O vínculo de origem desativado continua sendo a origem.
    await withOrg(app, orgA, (q) => q.exec("update users set disabled_at = $2 where account_id = $1", [person.accountId, now]));

    const card = await describeAccountForGrant(app, person.email.toUpperCase());
    expect(card).toMatchObject({ accountId: person.accountId, email: person.email, alreadyAdmin: false, origin: { organizationId: orgA, name: nameA } });
    expect(card?.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(card?.organizations).toEqual([
      { name: nameA, role: "operator", since: expect.any(String), disabled: true },
      { name: nameB, role: "operator", since: expect.any(String), disabled: false },
    ]);
    expect(await grantInstallationAdmin(app, person.email, nameB, now)).toEqual({ granted: false, reason: "organization_mismatch", origin: { name: nameA } });
  });

  it("is null for an e-mail with no account, and has no origin for an account with no link", async () => {
    expect(await describeAccountForGrant(app, `ninguem-${randomUUID()}@example.test`)).toBeNull();
    const email = `sem-vinculo-${randomUUID()}@example.test`;
    await withSystem(app, (q) => createAccount(q, { email, passwordHash: "x" }));
    expect(await describeAccountForGrant(app, email)).toMatchObject({ origin: null, organizations: [] });
  });

  it("never lists a support link", async () => {
    const person = await accountByInvite(orgA);
    await owner.pool.query("insert into users (organization_id, account_id, kind, email, name, role) values ($1, $2, 'support', $3, 'Suporte', 'admin')", [
      orgB,
      person.accountId,
      `suporte-${randomUUID()}@example.test`,
    ]);
    expect((await describeAccountForGrant(app, person.email))?.organizations.map((org) => org.name)).toEqual([nameA]);
  });
});
