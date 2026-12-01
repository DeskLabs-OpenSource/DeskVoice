// O aviso da central antes de salvar: integração nova e integração que agentes perdem.

/** Os nomes da tela que a central gravada ainda não tem: integração nova ou renomeada. */
export const newHookNames = (saved: readonly string[], current: readonly string[]): string[] =>
  current.filter((name) => name !== "" && !saved.includes(name));

/**
 * Os nomes gravados que saem ao salvar (apagados ou renomeados) e que algum agente tem na lista, e
 * quantos agentes perdem o acesso a pelo menos um deles.
 */
export function agentsLosing(saved: readonly string[], current: readonly string[], agents: ReadonlyArray<{ allowedWebhooks?: string[] }>): { names: string[]; count: number } {
  const leaving = saved.filter((name) => !current.includes(name));
  const losing = agents.filter((agent) => (agent.allowedWebhooks ?? []).some((name) => leaving.includes(name)));
  const names = leaving.filter((name) => losing.some((agent) => agent.allowedWebhooks?.includes(name)));
  return { names, count: losing.length };
}
