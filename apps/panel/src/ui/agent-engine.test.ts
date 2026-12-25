import { describe, expect, it } from "vitest";
import { agentEngineId, browserVoiceIssue } from "./agent-engine";

describe("motor efetivo no painel", () => {
  const pipeline = { id: "pipeline", assembled: true as const, unavailable: null, requiresKey: false, keyConfigured: false };
  const simulated = { id: "simulated", requiresKey: false, keyConfigured: false };
  const direct = { id: "openai-realtime", requiresKey: true, keyConfigured: false };
  const local = { engine: "simulated", pipeline: { transcriber: "whisper-local", brain: "ollama", model: "qwen2.5:3b", synthesizer: "piper-local", voiceId: "pt_BR-cadu-medium" } };
  it("permite chamada de Pipeline mesmo com engine simulado guardado e sem chave do motor", () => {
    expect(agentEngineId(local)).toBe("pipeline");
    expect(browserVoiceIssue(local, pipeline)).toBeNull();
    expect(browserVoiceIssue(local, simulated)).toBe("missing");
  });
  it("mantém o bloqueio se Pipeline não está disponível", () => {
    expect(browserVoiceIssue(local, { ...pipeline, unavailable: { reason: "no_transcriber_key" } })).toBe("pipeline_unavailable");
  });
  it("bloqueia o simulado real, motor ausente e motor direto sem chave", () => {
    expect(browserVoiceIssue({ engine: "simulated", pipeline: null }, simulated)).toBe("simulated");
    expect(browserVoiceIssue({ engine: "openai-realtime" }, undefined)).toBe("missing");
    expect(browserVoiceIssue({ engine: "openai-realtime" }, direct)).toBe("key_missing");
    expect(browserVoiceIssue({ engine: "openai-realtime" }, { ...direct, keyConfigured: true })).toBeNull();
  });
});
