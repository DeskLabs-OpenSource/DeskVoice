import { afterAll, describe, expect, it } from "vitest";
import { createOrganization, openTestDbs } from "../test/helpers";
import { deleteDirectoryEntry, listDirectory, saveDirectoryEntry, searchDirectory, type DirectoryInput } from "./directory";
import { withOrg } from "./with-org";

const { app, owner } = openTestDbs();
afterAll(async () => { await app.close(); await owner.close(); });
const entry: DirectoryInput = {
  name: "Farmácia Fictícia", category: "Farmácia", city: "São Paulo", state: "SP",
  phone: "+5531900000000", address: "", keywords: "drogaria", description: "Medicamentos e entrega em domicílio", source: "fixture", published: true,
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
      { id: published?.id, name: entry.name, category: entry.category, city: entry.city, state: entry.state, phone: entry.phone, address: "", description: entry.description },
    ]);
    expect(await withOrg(app, org, (q) => searchDirectory(q, "FarmáciaFictícia", "SãoPaulo", "SP"))).toMatchObject([{ id: published?.id }]);
    expect(await withOrg(app, org, (q) => searchDirectory(q, "entrega em domicilio", "São Paulo", "SP"))).toMatchObject([{ id: published?.id, description: entry.description }]);
    expect(await withOrg(app, org, (q) => listDirectory(q, "entrega em domicilio", 0))).toHaveLength(3);
    expect(await withOrg(app, org, (q) => searchDirectory(q, "drogaria", "São Paulo", "RJ"))).toEqual([]);
    expect(await withOrg(app, org, (q) => searchDirectory(q, "%", "São Paulo", "SP"))).toEqual([]);
    expect(await withOrg(app, org, (q) => listDirectory(q, "farmacia", 0))).toHaveLength(3);
    expect(await withOrg(app, other, (q) => deleteDirectoryEntry(q, published?.id ?? ""))).toBe(false);
    expect(await withOrg(app, org, (q) => deleteDirectoryEntry(q, published?.id ?? ""))).toBe(true);
    expect(await withOrg(app, org, (q) => searchDirectory(q, "farmacia", "São Paulo", "SP"))).toEqual([]);
  });
  it("grava, edita e preserva a descrição nos cadastros antigos", async () => {
    const org = await createOrganization(app, "directory description");
    const { description: _omitted, ...legacy } = entry;
    const added = await withOrg(app, org, q => saveDirectoryEntry(q, legacy));
    expect(added?.description).toBe("");
    const id = added!.id;
    expect(await withOrg(app, org, q => saveDirectoryEntry(q, { ...legacy, description: "Aplicação de injeções" }, id))).toMatchObject({ description: "Aplicação de injeções" });
    expect(await withOrg(app, org, q => saveDirectoryEntry(q, { ...legacy, name: "Farmácia Editada" }, id))).toMatchObject({ description: "Aplicação de injeções" });
    expect(await withOrg(app, org, q => searchDirectory(q, "aplicacao de injecoes", "São Paulo", "SP"))).toMatchObject([{ id }]);
    expect(await withOrg(app, org, q => saveDirectoryEntry(q, { ...legacy, description: "" }, id))).toMatchObject({ description: "" });
  });

});
