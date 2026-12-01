// "Integrações que este agente pode chamar": as caixas e o pedaço do salvar.
import { describe, expect, it } from "vitest";
import { allowedWebhooksPatch, webhookChoices } from "./allowed-webhooks";

describe("as caixas da aba Ferramentas", () => {
  it("uma por integração da central, na ordem dela, marcada quando está na lista", () => {
    expect(webhookChoices(["crm", "agenda", "erp"], ["erp", "crm"])).toEqual([
      { name: "crm", checked: true },
      { name: "agenda", checked: false },
      { name: "erp", checked: true },
    ]);
  });

  it("nome da lista que a central não tem mais não aparece", () => {
    expect(webhookChoices(["crm"], ["crm", "velho"])).toEqual([{ name: "crm", checked: true }]);
  });

  it("central vazia: nenhuma caixa", () => {
    expect(webhookChoices([], ["crm"])).toEqual([]);
  });
});

describe("o salvar", () => {
  it("agente que existe, lista igual: não manda o campo, e a rota mantém", () => {
    expect(allowedWebhooksPatch(["crm"], ["crm"], ["crm"], false)).toEqual({});
  });

  it("lista mudou: manda a lista inteira", () => {
    expect(allowedWebhooksPatch(["crm", "erp"], ["crm"], ["crm", "erp"], false)).toEqual({ allowedWebhooks: ["crm", "erp"] });
    expect(allowedWebhooksPatch([], ["crm"], ["crm"], false)).toEqual({ allowedWebhooks: [] });
  });

  it("com mudança, só vão os nomes que a central ainda tem", () => {
    expect(allowedWebhooksPatch(["velho", "crm"], ["velho"], ["crm"], false)).toEqual({ allowedWebhooks: ["crm"] });
  });

  it("agente novo manda sempre, mesmo vazia", () => {
    expect(allowedWebhooksPatch([], null, ["crm"], true)).toEqual({ allowedWebhooks: [] });
    expect(allowedWebhooksPatch(["crm"], null, undefined, true)).toEqual({ allowedWebhooks: ["crm"] });
  });
});
