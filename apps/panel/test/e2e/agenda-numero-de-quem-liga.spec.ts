import { expect, test, type Page } from "@playwright/test";
import agents from "../../src/i18n/pt-BR/agents";
import settings from "../../src/i18n/pt-BR/settings";
import { signIn, unique } from "./session";

// `agenda_compromissos` marcada com a opção da agenda desligada: a aba Ferramentas diz que, na ligação
// recebida, ela não consulta, e leva à opção. O CRM é só um endereço gravado: o teste não fala com ele.

const putSetting = async (page: Page, key: string, value: unknown) => expect((await page.request.put(`/api/v1/settings/${key}`, { data: { value } })).status()).toBe(200);

test("agenda_compromissos: a aba Ferramentas avisa quando a ligação recebida não consulta a agenda, e o caminho leva à opção", async ({ page }) => {
  await signIn(page);
  await putSetting(page, "whatsapp.connector", { type: "deskcomm", url: "https://crm.example.test", crmUrl: "https://crm.example.test", token: "e2e-token" });
  await putSetting(page, "agenda.trust_caller_id", null);
  try {
    const created = await page.request.post("/api/v1/agents", { data: { engine: "simulated", name: `Agenda ${unique()}`, tools: ["agenda_compromissos"] } });
    expect(created.status()).toBe(200);
    const id = ((await created.json()) as { data: { id: string } }).data.id;

    await page.goto(`/agents/${id}?aba=ferramentas`);
    const tool = page.getByRole("checkbox", { name: /^agenda_compromissos/ });
    const notice = page.getByText(agents.agendaNotTrusted);
    await expect(tool).toBeChecked();
    await expect(notice).toBeVisible();
    await tool.uncheck();
    await expect(notice).toHaveCount(0);
    await tool.check();
    await expect(notice).toBeVisible();

    await page.getByRole("link", { name: agents.dropFollowUpFixLink }).click();
    await expect(page).toHaveURL(/\/settings\/whatsapp#avancado$/);
    const option = page.getByRole("switch", { name: settings.crmTrustCallerSwitch });
    await expect(option).not.toBeChecked();
    await option.click();
    await expect(option).toBeChecked();

    // Ligada a opção, a ferramenta consulta, e o aviso sai.
    const loaded = page.waitForResponse("**/api/v1/settings/agenda.trust_caller_id");
    await page.goto(`/agents/${id}?aba=ferramentas`);
    await loaded;
    await expect(tool).toBeChecked();
    await expect(notice).toHaveCount(0);
  } finally {
    await putSetting(page, "agenda.trust_caller_id", null);
    await putSetting(page, "whatsapp.connector", null);
  }
});
