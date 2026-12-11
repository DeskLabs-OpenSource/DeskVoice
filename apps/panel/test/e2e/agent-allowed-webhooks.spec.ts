import { expect, test, type Page } from "@playwright/test";
import agents from "../../src/i18n/pt-BR/agents";
import common from "../../src/i18n/pt-BR/common";
import settings from "../../src/i18n/pt-BR/settings";
import { signIn, unique } from "./session";

// "Integrações que este agente pode chamar" na aba Ferramentas e o aviso na central (T6). A central
// começa e termina vazia, para não mudar o cartão de Integrações dos outros testes.

const putHooks = async (page: Page, value: unknown) => expect((await page.request.put("/api/v1/settings/webhooks.allowed", { data: { value } })).status()).toBe(200);

const allowedOf = async (page: Page, id: string): Promise<string[]> =>
  ((await (await page.request.get(`/api/v1/agents/${id}`)).json()) as { data: { allowedWebhooks: string[] } }).data.allowedWebhooks;

const save = async (page: Page) => {
  const patch = page.waitForRequest((request) => request.method() === "PATCH" && /\/api\/v1\/agents\/[^/]+$/.test(request.url()));
  await page.getByRole("button", { name: common.actions.save, exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: common.actions.saved })).toHaveText(common.actions.saved);
  return (await patch).postDataJSON() as { allowedWebhooks?: string[] };
};

test("integrações do agente: marcar, salvar, recarregar e continua marcada; a central avisa quem perde", async ({ page }) => {
  await signIn(page);
  const suffix = unique();
  const crm = `crm-${suffix}`;
  const agenda = `agenda-${suffix}`;
  await putHooks(page, null);
  try {
    const created = await page.request.post("/api/v1/agents", { data: { engine: "simulated", name: `Integrações ${suffix}`, tools: ["call_webhook"] } });
    expect(created.status()).toBe(200);
    const id = ((await created.json()) as { data: { id: string } }).data.id;

    // Central vazia: a frase com o link para Integrações, e nenhuma caixa.
    await page.goto(`/agents/${id}?aba=ferramentas`);
    const block = page.getByTestId("agent-allowed-webhooks");
    await expect(block.getByText(agents.webhooksAllowedEmpty)).toBeVisible();
    await expect(block.getByRole("link", { name: agents.webhooksAllowedLink })).toHaveAttribute("href", "/settings/integrations");
    await expect(block.getByRole("checkbox")).toHaveCount(0);

    await putHooks(page, [
      { name: crm, url: "https://hooks.example.test/crm" },
      { name: agenda, url: "https://hooks.example.test/agenda" },
    ]);
    await page.reload();
    const list = page.getByRole("list", { name: agents.webhooksAllowed });
    // Uma caixa por integração, na ordem da central, nenhuma marcada de fábrica.
    await expect(list.getByRole("checkbox")).toHaveCount(2);
    await expect(list.getByRole("listitem").first()).toContainText(crm);
    await expect(list.getByRole("checkbox", { name: crm })).not.toBeChecked();
    await expect(list.getByRole("checkbox", { name: agenda })).not.toBeChecked();

    await list.getByRole("checkbox", { name: crm }).check();
    expect((await save(page)).allowedWebhooks).toEqual([crm]);
    await page.reload();
    await expect(page.getByRole("list", { name: agents.webhooksAllowed }).getByRole("checkbox", { name: crm })).toBeChecked();
    await expect(page.getByRole("list", { name: agents.webhooksAllowed }).getByRole("checkbox", { name: agenda })).not.toBeChecked();
    expect(await allowedOf(page, id)).toEqual([crm]);

    // Salvar outra coisa não manda a lista, e ela fica.
    await page.getByRole("tab", { name: agents.tabs.agente }).click();
    await page.getByRole("textbox", { name: agents.name, exact: true }).fill(`Integrações ${suffix} editada`);
    expect((await save(page)).allowedWebhooks).toBeUndefined();
    expect(await allowedOf(page, id)).toEqual([crm]);

    // Sem `call_webhook`, o bloco some; a lista gravada fica.
    await page.getByRole("tab", { name: agents.tabs.ferramentas }).click();
    await page.getByRole("checkbox", { name: /call_webhook/ }).uncheck();
    await expect(page.getByTestId("agent-allowed-webhooks")).toHaveCount(0);

    // A central: renomear a que o agente tem avisa antes de salvar; a nova pede para marcar no agente.
    await page.goto("/settings/integrations");
    await page.getByRole("textbox", { name: settings.hookName, exact: true }).first().fill(`${crm}-2`);
    await expect(page.getByText(settings.hookAgentsLoseOne.replace("{names}", crm))).toBeVisible();
    await expect(page.getByText(settings.hookNewHint)).toBeVisible();
    await page.getByRole("button", { name: settings.saveHooks, exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: common.actions.saved })).toBeVisible();
    // Gravado: o agente perdeu o acesso, e o aviso some.
    expect(await allowedOf(page, id)).toEqual([]);
    await expect(page.getByText(settings.hookAgentsLoseOne.replace("{names}", crm))).toHaveCount(0);
  } finally {
    await putHooks(page, null);
  }
});
