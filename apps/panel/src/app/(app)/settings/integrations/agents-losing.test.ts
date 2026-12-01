// O aviso da central: integração nova e quantos agentes perdem o acesso ao salvar.
import { describe, expect, it } from "vitest";
import { agentsLosing, newHookNames } from "./agents-losing";

describe("integração nova", () => {
  it("nome que a central gravada não tem é novo; linha em branco não conta", () => {
    expect(newHookNames(["crm"], ["crm", "erp", ""])).toEqual(["erp"]);
    expect(newHookNames(["crm"], ["crm"])).toEqual([]);
  });

  it("renomear conta como nova", () => {
    expect(newHookNames(["crm"], ["crm-novo"])).toEqual(["crm-novo"]);
  });
});

describe("agentes que perdem o acesso", () => {
  const agents = [{ allowedWebhooks: ["crm", "erp"] }, { allowedWebhooks: ["crm"] }, { allowedWebhooks: [] }, {}];

  it("apagar uma integração conta cada agente que a tem uma vez", () => {
    expect(agentsLosing(["crm", "erp"], ["erp"], agents)).toEqual({ names: ["crm"], count: 2 });
  });

  it("renomear é sair: o nome antigo conta", () => {
    expect(agentsLosing(["crm", "erp"], ["crm", "erp2"], agents)).toEqual({ names: ["erp"], count: 1 });
  });

  it("agente que perde duas conta uma vez", () => {
    expect(agentsLosing(["crm", "erp"], [], agents)).toEqual({ names: ["crm", "erp"], count: 2 });
  });

  it("nada sai, ou o que sai não está em lista nenhuma: ninguém perde", () => {
    expect(agentsLosing(["crm"], ["crm", "novo"], agents)).toEqual({ names: [], count: 0 });
    expect(agentsLosing(["solto"], [], agents)).toEqual({ names: [], count: 0 });
  });
});
