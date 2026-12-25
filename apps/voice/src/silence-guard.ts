import { spokenLanguageOf, type Clock, type SpokenLanguage } from "@deskvoice/core";
import type { Schedule } from "./transport";

/**
 * Guarda contra o silêncio (antipadrão 15, desenho em `docs/specs/2026-11-14-ambiente-barulhento.md`).
 *
 * Com ruído de fundo (obra, música, outras vozes), a detecção de fala do provedor não vê o fim do
 * turno de quem ligou, e o agente fica esperando calado. A guarda percebe que quem ligou falou e
 * ficou sem resposta, e age uma vez por turno: primeiro pede ao provedor que dê a fala por encerrada
 * e responda (`closeCallerTurn`); se o agente continuar calado, pede para repetir (`say`).
 *
 * Pura: não conhece banco nem motor. Quem a liga aos eventos da sessão é `call-session.ts`.
 */

/** Sem texto novo de quem ligou e sem resposta do agente, depois do último texto. */
export const AFTER_WORDS_MS = 2500;
/**
 * Houve início de fala, sem texto e sem resposta, e a detecção de fala do provedor já viu o fim dela
 * (o OpenAI só transcreve depois do fim do turno). Contado do primeiro sinal do turno.
 */
export const WITHOUT_WORDS_MS = 8000;
/**
 * Houve início de fala, sem texto, e a detecção de fala do provedor ainda não viu o fim dela. É o
 * teto do ruído contínuo, contado do primeiro sinal do turno: o início de fala repetido não o adia.
 */
export const WHILE_SPEAKING_MS = 20000;
/** O turno foi fechado à força e o agente continua calado. */
export const AFTER_CLOSE_MS = 4000;
/** O Pipeline já fechou a fala: espere o prazo do cérebro (15 s) mais a síntese. */
export const PIPELINE_FINAL_WAIT_MS = 20_000;
// Os prazos acima são o ponto de partida do desenho, sem medida: a fatia 5 mede e ajusta.

/**
 * O pedido curto para repetir, no idioma do agente do trecho (`language` das dependências, escolhido
 * por `spokenLanguageOf`): o motor pipeline entrega o texto à voz como veio (DESA-517).
 */
export const ASK_TO_REPEAT: Readonly<Record<SpokenLanguage, string>> = {
  "pt-BR": "Desculpe, a linha está com bastante barulho. Pode repetir, por favor?",
  en: "Sorry, there's a lot of noise on the line. Could you repeat that, please?",
  es: "Disculpe, hay mucho ruido en la línea. ¿Puede repetir, por favor?",
};

/** O payload de `caller_unanswered`. */
export interface CallerUnanswered {
  action: "turn_closed" | "asked_to_repeat";
  /**
   * Quanto quem ligou esperou: do último texto novo dele, ou, se o turno não teve texto, do primeiro
   * sinal de fala do turno, até a ação.
   */
  waitedMs: number;
  /** O turno teve texto de quem ligou (e não só detecção de início de fala). */
  words: boolean;
}

export interface SilenceGuardDeps {
  clock: Clock;
  schedule: Schedule;
  /** O idioma do agente do trecho, como gravado (`en-US`): o pedido para repetir sai nele. */
  language: string;
  closeCallerTurn(): void;
  say(text: string): void;
  /** O provedor já prepara a resposta, que ainda não chegou em áudio (`VoiceSession.answering`). */
  answering(): boolean;
  /** Cada ação da guarda, para a linha do tempo. */
  acted(report: CallerUnanswered): void;
}

export interface SilenceGuard {
  /** Quem ligou dá sinal de fala (`callerActivity` do motor). */
  callerActivity(signal: { words: boolean }): void;
  /** A detecção de fala do provedor viu o fim da fala de quem ligou (OpenAI: `speech_stopped`). */
  callerSpeechStopped(): void;
  /** O Pipeline já recebeu a transcrição final; não tente fechar a fala outra vez. */
  callerTranscriptFinal(): void;
  /**
   * Chegou áudio do agente: ele respondeu. `durationMs` é quanto o pedaço leva para tocar. Até o
   * último pedaço terminar de tocar, sinal de quem ligou é ignorado: o modelo gera mais rápido que o
   * tempo real, e a transcrição da fala anterior pode chegar depois da resposta (a OpenAI diz que ela
   * corre em paralelo à resposta). Sem isto, a guarda armaria com a fala já respondida e falaria por
   * cima da resposta que ainda toca.
   */
  agentAudio(durationMs: number): void;
  /** Quem ligou falou por cima e o que faltava tocar foi descartado: o agente parou de falar agora. */
  agentInterrupted(): void;
  /** Uma ferramenta começou. Enquanto alguma estiver em curso (aprovação em espera inclusive), a guarda não arma. */
  toolStarted(): void;
  toolFinished(): void;
  /** Despedida ou encerramento: a guarda não arma mais nesta chamada. */
  stop(): void;
  /**
   * A vez aberta neste instante, para o `openTurn` de `call_ended` (desenho do follow-up da ligação
   * que caiu, seção 3.1): `agent_speaking` enquanto o áudio do agente que já chegou ainda toca;
   * `caller_waiting` só quando quem ligou esperou além do prazo da guarda, que já fechou o turno à
   * força (fase `closed`). Enquanto o prazo corre (`listening`), a vez conta como fechada: é o "tchau"
   * seguido do desligar (decisão de 16/11, depois da 1ª reprovação do #367). Só leitura: não muda nada. Depois de `stop`, a guarda
   * desarmada não vê mais quem ligou esperando; quem lê precisa ler antes.
   */
  openTurn(): "agent_speaking" | "caller_waiting" | null;
  /** Quem ligou falou e a guarda espera a resposta do agente (prazo correndo ou turno fechado). Só leitura. */
  armed(): boolean;
}

type Phase =
  | { kind: "idle" }
  /** Quem ligou falou e o agente ainda não respondeu. */
  | { kind: "listening" }
  /** O turno foi fechado à força; falta o agente responder. */
  | { kind: "closed" };

export function createSilenceGuard(deps: SilenceGuardDeps): SilenceGuard {
  const { clock, schedule } = deps;
  const askToRepeat = ASK_TO_REPEAT[spokenLanguageOf(deps.language)];
  let phase: Phase = { kind: "idle" };
  let stopped = false;
  let toolsRunning = 0;
  let turnWords = false;
  /** Desde quando quem ligou espera (ver `waitedMs`). */
  let since = 0;
  /** Quando vence o prazo armado em `listening`. */
  let deadline = 0;
  /** Até quando o áudio do agente que já chegou ainda está tocando. */
  let agentSpeakingUntil = 0;
  let cancel: () => void = () => undefined;

  const now = (): number => clock.now().getTime();
  const disarm = (): void => {
    cancel();
    cancel = () => undefined;
    phase = { kind: "idle" };
  };
  const arm = (delayMs: number, fire: () => void): void => {
    cancel();
    cancel = schedule(fire, delayMs);
  };
  const report = (action: CallerUnanswered["action"]): CallerUnanswered => ({ action, waitedMs: Math.max(0, now() - since), words: turnWords });

  function listen(delayMs: number): void {
    phase = { kind: "listening" };
    deadline = now() + delayMs;
    arm(delayMs, () => {
      phase = { kind: "closed" };
      deps.closeCallerTurn();
      deps.acted(report("turn_closed"));
      let waitedForAnswer = false;
      const ask = (): void => {
        // A resposta já vem (o áudio chega uns 700 ms depois do fim da fala): o pedido entraria na
        // fila atrás dela e soaria logo depois. Espera mais um prazo, uma vez só; o áudio que chegar
        // desarma. Sem áudio até lá, pede mesmo assim: o motor pode ficar dizendo que responde sem
        // responder (um `response.create` recusado), e quem ligou não pode ficar no silêncio.
        if (!waitedForAnswer && deps.answering()) {
          waitedForAnswer = true;
          return arm(AFTER_CLOSE_MS, ask);
        }
        // Depois de pedir para repetir, não insiste: só um sinal novo de quem ligou arma de novo.
        disarm();
        deps.say(askToRepeat);
        deps.acted(report("asked_to_repeat"));
      };
      arm(AFTER_CLOSE_MS, ask);
    });
  }

  /** Rearma para o instante `at` (nunca antes de agora), na fase `listening`. */
  const listenUntil = (at: number): void => listen(Math.max(0, at - now()));
  const ignoring = (): boolean => stopped || toolsRunning > 0 || now() < agentSpeakingUntil;

  return {
    callerActivity({ words }) {
      if (ignoring()) return;
      if (phase.kind === "idle") {
        turnWords = words;
        since = now();
        listen(words ? AFTER_WORDS_MS : WHILE_SPEAKING_MS);
        return;
      }
      // Detecção de início de fala sem texto não adia o teto, contado de `since`: com ruído contínuo
      // ela nunca pararia, e o ruído que oscila (início, fim, início) adiaria o fechamento para
      // sempre. Ela só desfaz o prazo curto do fim de fala visto, de volta ao teto (DESA-586).
      if (!words) {
        if (phase.kind === "listening" && !turnWords && deadline < since + WHILE_SPEAKING_MS) listenUntil(since + WHILE_SPEAKING_MS);
        return;
      }
      // Texto novo: quem ligou ainda fala. O prazo recomeça, e a guarda não fala por cima. Depois do
      // fechamento à força, é a pessoa que seguiu falando: um turno novo começa.
      turnWords = true;
      since = now();
      listen(AFTER_WORDS_MS);
    },
    callerSpeechStopped() {
      // Com texto no turno, quem governa é o prazo do texto.
      if (ignoring() || phase.kind !== "listening" || turnWords) return;
      // A fala acabou e o provedor deve responder sozinho: espera o prazo do texto depois do fim, ao
      // menos WITHOUT_WORDS_MS do primeiro sinal, e nunca além do teto (DESA-586).
      listenUntil(Math.min(since + WHILE_SPEAKING_MS, Math.max(since + WITHOUT_WORDS_MS, now() + AFTER_WORDS_MS)));
    },
    callerTranscriptFinal() {
      if (ignoring() || phase.kind === "idle") return;
      phase = { kind: "listening" };
      deadline = now() + PIPELINE_FINAL_WAIT_MS;
      arm(PIPELINE_FINAL_WAIT_MS, () => {
        disarm();
        deps.say(askToRepeat);
        deps.acted(report("asked_to_repeat"));
      });
    },
    agentAudio(durationMs) {
      disarm();
      agentSpeakingUntil = Math.max(now(), agentSpeakingUntil) + durationMs;
    },
    agentInterrupted() {
      agentSpeakingUntil = 0;
    },
    toolStarted() {
      toolsRunning++;
      disarm();
    },
    toolFinished() {
      toolsRunning = Math.max(0, toolsRunning - 1);
    },
    stop() {
      stopped = true;
      disarm();
    },
    openTurn() {
      if (now() < agentSpeakingUntil) return "agent_speaking";
      if (phase.kind === "closed") return "caller_waiting";
      return null;
    },
    armed() {
      return phase.kind !== "idle";
    },
  };
}
