import { claimTask, completeTask, failTask, listenTasks, nextTaskRunAt, recordEvent, requeueStaleTasks, resumeOpenAgendaWrites, withOrg, withSystem, type ClaimedTask } from "@deskvoice/core";
import type { Logger } from "./log";
import { createOrganizationDeletions } from "./organization-deletions";
import type { Routine, RoutineDeps } from "./types";

/** Agenda `fn` para daqui a `delayMs` e devolve como cancelar. Injetável: teste não espera tempo real. */
export type Schedule = (fn: () => void, delayMs: number) => () => void;

export interface RunnerOptions extends RoutineDeps {
  routines: Map<string, Routine>;
  schedule?: Schedule;
  log?: Logger;
  /** A escuta da fila caiu e o runner não acorda mais sozinho. Sem isto, o erro derruba o processo. */
  onFatal?: (error: Error) => void;
}

export interface Runner {
  /** Para de reivindicar, espera a tarefa em curso terminar e não deixa timer vivo. */
  close(): Promise<void>;
}

const DONE_RETENTION_DAYS = 7;
const RETRY_AFTER_ERROR_MS = 5000;
// Maior atraso que `setTimeout` aceita; tarefa mais distante que isso só rearma o timer.
const MAX_TIMER_MS = 2 ** 31 - 1;

const realSchedule: Schedule = (fn, delayMs) => {
  const timer = setTimeout(fn, delayMs);
  return () => clearTimeout(timer);
};

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/**
 * Consome a fila: acorda quando uma tarefa entra (NOTIFY) e quando chega a hora da próxima
 * agendada (timer), nunca por polling. Executa uma tarefa de cada vez.
 */
export async function startRunner(options: RunnerOptions): Promise<Runner> {
  const { db, clock, routines } = options;
  const schedule = options.schedule ?? realSchedule;
  const log: Logger = options.log ?? (() => undefined);
  let closed = false;
  let wakeRequested = false;
  let draining: Promise<void> | undefined;
  let cancelTimer: (() => void) | undefined;
  const deletions = createOrganizationDeletions(options, log);

  const arm = (delayMs: number | undefined): void => {
    cancelTimer?.();
    cancelTimer = undefined;
    if (delayMs === undefined || closed) return;
    cancelTimer = schedule(wake, Math.min(Math.max(delayMs, 0), MAX_TIMER_MS));
  };

  async function execute(task: ClaimedTask): Promise<void> {
    let error: string | undefined;
    try {
      const routine = routines.get(task.kind);
      if (!routine) throw new Error(`Unknown task kind ${JSON.stringify(task.kind)}: no file in src/routines handles it`);
      await routine.run(task, options);
    } catch (cause) {
      error = messageOf(cause);
    }

    let outcome: "done" | "retrying" | "failed" = "done";
    if (error === undefined) await completeTask(db, task.id);
    else outcome = (await failTask(db, task.id, error, clock.now())).status === "queued" ? "retrying" : "failed";
    log(error === undefined ? "info" : "error", "task finished", { taskId: task.id, kind: task.kind, attempt: task.attempts, outcome, error });

    const { callId } = task;
    if (callId === null) return;
    try {
      await withOrg(db, task.organizationId, (q) =>
        recordEvent(q, callId, "task_finished", { taskId: task.id, kind: task.kind, outcome, attempt: task.attempts, ...(error !== undefined && { error }) }, clock.now()),
      );
    } catch (cause) {
      // A tarefa já tem o desfecho gravado; a linha do tempo incompleta não justifica repeti-la.
      log("error", "could not record task_finished", { taskId: task.id, error: messageOf(cause) });
    }
  }

  async function drain(): Promise<void> {
    while (wakeRequested && !closed) {
      wakeRequested = false;
      try {
        // A exclusão de organização com lápide (R8, fatia 9b): na partida e a cada volta, antes da
        // fila. A que parou (o WAHA fora do ar) só é tentada de novo em 1 minuto.
        const deletionIn = await deletions.run();
        // Tarefa que ficou `running` porque o processo morreu no meio volta para a fila, também a de
        // outro processo que morreu com este de pé.
        const recovered = await requeueStaleTasks(db, clock.now());
        if (recovered.queued > 0) log("info", "stale running tasks returned to the queue", { count: recovered.queued });
        if (recovered.failed > 0) log("error", "stale running tasks given up after the last attempt", { count: recovered.failed });
        // `closed` vem antes de reivindicar: a tarefa pega na parada ficaria presa, com uma tentativa a menos.
        while (!closed) {
          const task = await claimTask(db, clock.now());
          if (task === null) break;
          await execute(task);
        }
        // Tarefa agendada e tarefa reagendada depois de falha não avisam quando a hora chega:
        // o runner dorme até a mais próxima que ele pode pegar (a de organização suspensa espera).
        const next = await nextTaskRunAt(db);
        const taskIn = next ? next.getTime() - clock.now().getTime() : undefined;
        arm(deletionIn === undefined ? taskIn : Math.min(taskIn ?? deletionIn, deletionIn));
      } catch (cause) {
        log("error", "queue pass failed; will retry", { error: messageOf(cause) });
        arm(RETRY_AFTER_ERROR_MS);
      }
    }
  }

  function wake(): void {
    if (closed) return;
    wakeRequested = true;
    draining ??= drain().finally(() => {
      draining = undefined;
    });
  }

  // Faxina barata, uma vez por partida: tarefa concluída ou cancelada há mais de 7 dias não serve
  // mais a ninguém. A idade é medida pelo `run_at`, que é o que a tabela guarda.
  const purged = await withSystem(db, (q) =>
    q.exec(`delete from tasks where status in ('done', 'canceled') and run_at < $1::timestamptz - make_interval(days => $2)`, [clock.now(), DONE_RETENTION_DAYS]),
  );
  if (purged > 0) log("info", "old finished tasks deleted", { count: purged });

  const resumed = await resumeOpenAgendaWrites(db);
  if (resumed > 0) log("info", "open agenda writes without a task returned to the queue", { count: resumed });

  const stopListening = await listenTasks(db, wake, options.onFatal);
  wake();

  return {
    async close() {
      closed = true;
      arm(undefined);
      await stopListening();
      await draining;
    },
  };
}
