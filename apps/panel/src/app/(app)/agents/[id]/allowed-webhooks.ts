// "Integrações que este agente pode chamar" (aba Ferramentas): o que a tela mostra e o que o salvar manda.

/** As caixas da tela: uma por integração da central, na ordem dela. Nome da lista que saiu da central não aparece. */
export const webhookChoices = (central: readonly string[], chosen: readonly string[]): Array<{ name: string; checked: boolean }> =>
  central.map((name) => ({ name, checked: chosen.includes(name) }));

/**
 * O pedaço do salvar. Sem mudança no agente que já existe, não manda nada: a rota mantém a lista. Com
 * mudança, manda só os nomes que a central ainda tem (a rota recusa o resto). Central sem carregar: a
 * lista como está no rascunho.
 */
export function allowedWebhooksPatch(draft: readonly string[], saved: readonly string[] | null, central: readonly string[] | undefined, isNew: boolean): { allowedWebhooks?: string[] } {
  if (!isNew && saved !== null && draft.length === saved.length && draft.every((name, index) => name === saved[index])) return {};
  return { allowedWebhooks: central === undefined ? [...draft] : draft.filter((name) => central.includes(name)) };
}
