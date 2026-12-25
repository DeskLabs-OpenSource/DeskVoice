import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../types";
import tool from "./search_directory";

const input = { term: "farmácia", city: "São Paulo", state: "São Paulo" };
const row = { id: "fixture", name: "Farmácia Fictícia", category: "Farmácia", city: "São Paulo", state: "SP", phone: "+5531900000000", address: "", description: "Medicamentos e entrega em domicílio" };
describe("search_directory", () => {
  it("usa filtros parametrizados e devolve só os contatos encontrados", async () => {
    const many = vi.fn().mockResolvedValue([row]);
    const result = await tool.run(input, { q: { many } } as unknown as ToolContext);
    expect(result).toMatchObject({ ok: true, data: { entries: [{ ...row, state: "São Paulo" }] } });
    expect(many).toHaveBeenCalledWith(expect.stringContaining("where published"), ["SP", "sao paulo", "farmacia"]);
    expect(many.mock.calls[0]?.[0]).toContain("description");
  });
  it.each([
    ["SP", "SP"], ["São Paulo", "SP"], [" sao  paulo ", "SP"], ["Estado de São Paulo", "SP"],
    ["Minas Gerais", "MG"], ["Pará", "PA"], ["Paraná", "PR"], ["Distrito Federal", "DF"],
    ["Estado do Rio Grande do Sul", "RS"], ["Mato Grosso do Sul", "MS"],
  ])("converte %s para %s sem pedir siglas", async (name, code) => {
    const many = vi.fn().mockResolvedValue([]);
    await tool.run({ ...input, state: name }, { q: { many } } as unknown as ToolContext);
    expect(many).toHaveBeenCalledWith(expect.any(String), [code, "sao paulo", "farmacia"]);
  });
  it.each([
    [{}, "Qual empresa ou serviço você procura?"],
    [{ term: "", city: "", state: "" }, "Qual empresa ou serviço você procura?"],
    [{ term: "farmácia", city: "Marília", state: "XX" }, "Em qual estado?"],
    [{ term: "farmácia", city: "Marília", state: null }, "Em qual estado?"],
    [{ term: "farmácia", city: "", state: "São Paulo" }, "Em qual cidade?"],
    [{ term: "farmácia", state: "São Paulo" }, "Em qual cidade?"],
  ] as const)("pede só o dado necessário sem consultar o banco: %j", async (args, question) => {
    const many = vi.fn();
    const parsed = tool.inputSchema.parse(args);
    const result = await tool.run(parsed, { q: { many } } as unknown as ToolContext);
    expect(result).toMatchObject({ ok: true, data: { status: "needs_information" } });
    expect(result.message).toContain(question);
    expect(many).not.toHaveBeenCalled();
  });
  it("devolve sugestão de cidade e de empresa sem expor contato antes da confirmação", async () => {
    const many = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([{ city: "João Ramalho" }])
      .mockResolvedValueOnce([]).mockResolvedValueOnce([{ city: "João Ramalho" }]).mockResolvedValueOnce([{ name: "Alfa Cell", category: "Celulares" }]);
    const ctx = { q: { many } } as unknown as ToolContext;
    expect(await tool.run({ term: "alfa", city: "João Hamal", state: "São Paulo" }, ctx)).toMatchObject({
      ok: true, data: { entries: [], recovery: { kind: "confirm_city", city: "João Ramalho" } },
    });
    expect(await tool.run({ term: "alfa", city: "João Ramalho", state: "São Paulo" }, ctx)).toMatchObject({
      ok: true, data: { entries: [], recovery: { kind: "confirm_business", choices: [{ name: "Alfa Cell", category: "Celulares" }] } },
    });
  });
  it("não oferece dados inventados quando o guia está vazio", async () => {
    const result = await tool.run(input, { q: { many: vi.fn().mockResolvedValue([]) } } as unknown as ToolContext);
    expect(result).toMatchObject({ ok: true, data: { entries: [] } });
    expect(result.message).toContain("Não encontrei");
  });
  it("falha com uma frase útil, sem expor o erro do banco", async () => {
    const result = await tool.run(input, { q: { many: vi.fn().mockRejectedValue(new Error("erro interno")) } } as unknown as ToolContext);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("indisponível");
    expect(result.message).not.toContain("erro interno");
  });
});
