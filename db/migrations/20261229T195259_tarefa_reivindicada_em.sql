-- Quando a tarefa foi reivindicada. Sem isto, a tarefa de um processo que morreu no meio só voltava à
-- fila na partida seguinte, e só se estivesse marcada para mais de 10 minutos antes. A que estava
-- `running` antes desta migration fica nula, e vale o `run_at` dela, como até aqui.
alter table tasks add column claimed_at timestamptz;
create index tasks_running_idx on tasks (claimed_at) where status = 'running';
