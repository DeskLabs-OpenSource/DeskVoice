import { describe, expect, it, vi } from "vitest";
import type { ToolContext } from "../types";
import tool from "./search_directory";

const input = { term: "farmácia", city: "São Paulo", state: "SP" as const };
const row = { id: "fixture", name: "Farmácia Fictícia", category: "Farmácia", city: "São Paulo", state: "SP", phone: "+5531900000000", address: "" };
describe("search_directory", () => {
  it("usa filtros parametrizados e devolve só os contatos encontrados", async () => {
    const many = vi.fn().mockResolvedValue([row]);
    const result = await tool.run(input, { q: { many } } as unknown as ToolContext);
    expect(result).toMatchObject({ ok: true, data: { entries: [row] } });
    expect(many).toHaveBeenCalledWith(expect.stringContaining("where published"), ["SP", "sao paulo", "farmacia"]);
  });
  it("exige cidade e UF válidas", () => {
    expect(tool.inputSchema.safeParse({ term: "farmácia", city: "", state: "SP" }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ term: "farmácia", city: "Marília", state: "XX" }).success).toBe(false);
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
