import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { findMcpServerToken, markMcpServerTokenUsed } from "./mcp-server-tokens";
import { hashToken } from "./password";
import { withOrg, withSystem } from "./with-org";

/**
 * O token do servidor MCP diz de qual organização é o pedido que chega sem sessão. O que este arquivo
 * prova: cada token encontra a SUA organização, revogado não encontra nenhuma, e o carimbo de uso não
 * deixa a credencial atravessar.
 */
const { app, owner } = openTestDbs();
const now = new Date("2026-05-10T12:00:00.000Z");
let orgA: string;
let orgB: string;

async function issue(organizationId: string, options: { revoked?: boolean; name?: string } = {}): Promise<{ token: string; id: string }> {
  const token = `dvm_${randomBytes(18).toString("base64url")}`;
  const row = await withOrg(app, organizationId, (q) =>
    q.one<{ id: string }>(
      "insert into mcp_server_tokens (organization_id, name, token_hash, scopes, revoked_at) values ($1, $2, $3, $4, $5) returning id",
      [organizationId, options.name ?? "Sistema de fora", hashToken(token), ["read"], options.revoked === true ? now : null],
    ),
  );
  if (row === null) throw new Error("token não inserido");
  return { token, id: row.id };
}

beforeAll(async () => {
  orgA = await createOrganization(app, "MCP server A");
  orgB = await createOrganization(app, "MCP server B");
});
afterAll(async () => {
  await app.close();
  await owner.close();
});

describe("findMcpServerToken", () => {
  it("cada token encontra a própria organização, e não a vizinha", async () => {
    const a = await issue(orgA);
    const b = await issue(orgB);
    expect(await findMcpServerToken(app, a.token)).toEqual({ tokenId: a.id, organizationId: orgA, scopes: ["read"], suspended: false });
    expect(await findMcpServerToken(app, b.token)).toEqual({ tokenId: b.id, organizationId: orgB, scopes: ["read"], suspended: false });
  });

  it("revogado, inventado e curto demais não encontram ninguém", async () => {
    const revoked = await issue(orgA, { name: "revogado", revoked: true });
    expect(await findMcpServerToken(app, revoked.token)).toBeNull();
    expect(await findMcpServerToken(app, `dvm_${randomUUID()}`)).toBeNull();
    expect(await findMcpServerToken(app, "curto")).toBeNull();
  });

  it("o token de organização suspensa é achado como suspenso, e volta a valer na reativação", async () => {
    const org = await createOrganization(app, "MCP server suspensa");
    const a = await issue(org, { name: "suspensa" });
    const suspend = (at: Date | null) => withSystem(app, (q) => q.exec("update organizations set suspended_at = $2 where id = $1", [org, at]));
    await suspend(now);
    expect(await findMcpServerToken(app, a.token)).toMatchObject({ tokenId: a.id, organizationId: org, suspended: true });
    await suspend(null);
    expect(await findMcpServerToken(app, a.token)).toMatchObject({ tokenId: a.id, organizationId: org, suspended: false });
  });

  it("o token em claro não fica no banco", async () => {
    const a = await issue(orgB, { name: "sem-claro" });
    const rows = await withSystem(app, (q) => q.many<{ token_hash: string }>("select token_hash from mcp_server_tokens"));
    expect(rows.map((row) => row.token_hash)).not.toContain(a.token);
    expect(rows.map((row) => row.token_hash)).toContain(hashToken(a.token));
  });

  it("o carimbo de uso grava a hora e não muda o que o token encontra", async () => {
    const a = await issue(orgA, { name: "carimbo" });
    const before = await withOrg(app, orgA, (q) => q.one<{ last_used_at: Date | null }>("select last_used_at from mcp_server_tokens where id = $1", [a.id]));
    expect(before?.last_used_at).toBeNull();
    await markMcpServerTokenUsed(app, { tokenId: a.id, organizationId: orgA });
    const after = await withOrg(app, orgA, (q) => q.one<{ last_used_at: Date | null }>("select last_used_at from mcp_server_tokens where id = $1", [a.id]));
    expect(after?.last_used_at).not.toBeNull();
    expect(await findMcpServerToken(app, a.token)).toMatchObject({ organizationId: orgA });
  });

  it("carimbar token que não existe não lança", async () => {
    await expect(markMcpServerTokenUsed(app, { tokenId: randomUUID(), organizationId: orgA })).resolves.toBeUndefined();
  });

  it("o carimbo fica preso à organização do principal: com a organização errada, o token não é carimbado", async () => {
    const a = await issue(orgA, { name: "carimbo-cruzado" });
    await markMcpServerTokenUsed(app, { tokenId: a.id, organizationId: orgB });
    const row = await withOrg(app, orgA, (q) => q.one<{ last_used_at: Date | null }>("select last_used_at from mcp_server_tokens where id = $1", [a.id]));
    expect(row?.last_used_at).toBeNull();
  });
});
