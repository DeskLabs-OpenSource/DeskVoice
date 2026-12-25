import { afterAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { deleteDirectoryEntry, listDirectory, saveDirectoryEntry, searchDirectory, type DirectoryInput } from "./directory";
import { withOrg } from "./with-org";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });
const entry: DirectoryInput = {
  name: "Farmácia Fictícia", category: "Farmácia", city: "São Paulo", state: "SP",
  phone: "+5531900000000", address: "", keywords: "drogaria", source: "fixture", published: true,
};

describe("guia comercial", () => {
  it("busca sem acento, respeita UF, cidade, publicação e organização", async () => {
    const org = await createOrganization(app, "directory A");
    const other = await createOrganization(app, "directory B");
    const save = (organizationId: string, value: DirectoryInput) => withOrg(app, organizationId, (q) => saveDirectoryEntry(q, value));
    const published = await save(org, entry);
    await save(org, { ...entry, name: "Rascunho", published: false });
    await save(org, { ...entry, name: "Outra cidade", city: "Santos" });
    await save(other, { ...entry, name: "Outra organização" });
    expect(await withOrg(app, org, (q) => searchDirectory(q, "farmacia", "Sao Paulo", "SP"))).toEqual([
      { id: published?.id, name: entry.name, category: entry.category, city: entry.city, state: entry.state, phone: entry.phone, address: "" },
    ]);
    expect(await withOrg(app, org, (q) => searchDirectory(q, "drogaria", "São Paulo", "RJ"))).toEqual([]);
    expect(await withOrg(app, org, (q) => searchDirectory(q, "%", "São Paulo", "SP"))).toEqual([]);
    expect(await withOrg(app, org, (q) => listDirectory(q, "farmacia", 0))).toHaveLength(3);
    expect(await withOrg(app, other, (q) => deleteDirectoryEntry(q, published?.id ?? ""))).toBe(false);
    expect(await withOrg(app, org, (q) => deleteDirectoryEntry(q, published?.id ?? ""))).toBe(true);
    expect(await withOrg(app, org, (q) => searchDirectory(q, "farmacia", "São Paulo", "SP"))).toEqual([]);
  });
});
