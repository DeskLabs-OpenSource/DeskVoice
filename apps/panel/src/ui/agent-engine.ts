import type { Agent, Engine } from "./types";

/** Mesma seleção da sessão de voz: a coluna pipeline tem precedência sobre engine. */
export function agentEngineId(agent: Pick<Agent, "engine" | "pipeline">): string {
  return agent.pipeline !== null && agent.pipeline !== undefined ? "pipeline" : agent.engine;
}

type ReadyEngine = Pick<Engine, "id" | "requiresKey" | "keyConfigured" | "assembled" | "unavailable">;

/** Preparo da chamada pelo navegador. A sessão do servidor confere cada peça e as permissões ao abrir. */
export function browserVoiceIssue(agent: Pick<Agent, "engine" | "pipeline">, engine: ReadyEngine | undefined): "missing" | "simulated" | "key_missing" | "pipeline_unavailable" | null {
  const effective = agentEngineId(agent);
  if (effective === "simulated") return "simulated";
  if (!engine || engine.id !== effective) return "missing";
  if (effective === "pipeline") return engine.assembled === true && engine.unavailable === null ? null : "pipeline_unavailable";
  return engine.requiresKey && !engine.keyConfigured ? "key_missing" : null;
}
