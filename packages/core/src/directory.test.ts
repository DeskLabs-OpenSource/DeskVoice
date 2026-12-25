import { describe, expect, it, vi } from "vitest";
import { DIRECTORY_DESCRIPTION_MAX, directoryEntry, listDirectory, saveDirectoryEntry, searchDirectory, recoverDirectorySearch, directoryVocabulary, mergeDirectoryVocabulary } from "./directory";
import type { OrgQuery } from "./types";

const legacy = {
  name: "Empresa Fictícia", category: "Comércio", city: "Marília", state: "SP" as const,
  phone: "+5518990000000", address: "", keywords: "", source: "fixture", published: true,
};
const id = "fixture";
describe("descrição de produtos e serviços do guia", () => {
  it("aceita clientes anteriores, a descrição opcional e valida o limite", () => {
    expect(directoryEntry.safeParse(legacy).success).toBe(true);
    expect(directoryEntry.parse({ ...legacy, description: "  Entrega em domicílio  " }).description).toBe("Entrega em domicílio");
    expect(directoryEntry.safeParse({ ...legacy, description: "a".repeat(DIRECTORY_DESCRIPTION_MAX + 1) }).success).toBe(false);
  });
  it("salva descrição como parâmetro e usa vazio para cadastros novos sem esse campo", async () => {
    const one = vi.fn().mockResolvedValue(null);
    const q = { one, organizationId: "org" } as unknown as OrgQuery;
    await saveDirectoryEntry(q, { ...legacy, description: "Produtos de limpeza" });
    expect(one.mock.calls[0]?.[0]).toContain("description, organization_id");
    expect(one.mock.calls[0]?.[1].slice(-2)).toEqual(["Produtos de limpeza", "org"]);
    await saveDirectoryEntry(q, legacy);
    expect(one.mock.calls[1]?.[1].slice(-2)).toEqual(["", "org"]);
  });
  it("preserva a descrição se um cliente antigo não enviar o campo ao editar, mas permite apagar", async () => {
    const one = vi.fn().mockResolvedValue(null);
    const q = { one } as unknown as OrgQuery;
    await saveDirectoryEntry(q, legacy, id);
    expect(one.mock.calls[0]?.[0]).toContain("description=coalesce($10, description)");
    expect(one.mock.calls[0]?.[1].slice(-2)).toEqual([null, id]);
    await saveDirectoryEntry(q, { ...legacy, description: "" }, id);
    expect(one.mock.calls[1]?.[1].slice(-2)).toEqual(["", id]);
  });
  it("pesquisa na descrição sem retirar o filtro de publicação", async () => {
    const many = vi.fn().mockResolvedValue([]);
    const q = { many } as unknown as OrgQuery;
    await searchDirectory(q, "entrega em domicílio", "Marília", "SP");
    expect(many).toHaveBeenCalledWith(expect.stringContaining("where published"), ["SP", "marilia", "entrega em domicilio"]);
    expect(many.mock.calls[0]?.[0]).toContain("keywords || ' ' || description");
    await listDirectory(q, "entrega em domicílio", 0);
    expect(many.mock.calls[1]?.[0]).toContain("keywords || ' ' || description");
  });
  it("sugere uma cidade próxima sem retornar dados de contato", async () => {
    const many = vi.fn().mockResolvedValueOnce([{ city: "João Ramalho" }, { city: "Santos" }]);
    const q = { many } as unknown as OrgQuery;
    expect(await recoverDirectorySearch(q, "João Hamal", "SP")).toEqual({ kind: "confirm_city", city: "João Ramalho" });
    expect(many).toHaveBeenCalledTimes(1);
    expect(many).toHaveBeenCalledWith(expect.stringContaining("where published and state = $1"), ["SP"]);
  });
  it("não confunde uma cidade distante e pede confirmação de empresa em cidade já conhecida", async () => {
    const many = vi.fn().mockResolvedValueOnce([{ city: "João Ramalho" }]).mockResolvedValueOnce([{ city: "João Ramalho" }]).mockResolvedValueOnce([{ name: "Alfa Cell", category: "Celulares" }]);
    const q = { many } as unknown as OrgQuery;
    expect(await recoverDirectorySearch(q, "Curitiba", "SP")).toEqual({ kind: "repeat_city" });
    expect(await recoverDirectorySearch(q, "João Ramalho", "SP")).toEqual({ kind: "confirm_business", choices: [{ name: "Alfa Cell", category: "Celulares" }] });
    expect(many.mock.calls[2]?.[0]).toContain("where published and state = $1");
    expect(many.mock.calls[2]?.[0]).not.toContain("phone");
  });
  it("mescla somente nomes, cidades e categorias públicas com os termos do operador", async () => {
    const many = vi.fn().mockResolvedValue([{ name: "Alfa Cell", city: "João Ramalho", category: "Celulares" }]);
    const publicTerms = await directoryVocabulary({ many } as unknown as OrgQuery);
    expect(many.mock.calls[0]?.[0]).toContain("where published");
    expect(mergeDirectoryVocabulary(["Guia Mais", "JOÃO RAMALHO"], [...publicTerms, "<inválido>"])).toEqual(["Guia Mais", "JOÃO RAMALHO", "Alfa Cell", "Celulares"]);
    expect(mergeDirectoryVocabulary([], Array.from({ length: 55 }, (_, i) => "Termo " + i))).toHaveLength(50);
  });

});
