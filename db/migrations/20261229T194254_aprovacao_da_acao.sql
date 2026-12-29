-- A aprovação passa a dizer qual ação ela libera. Até aqui guardava só a pergunta e a ligação.
--
-- `tool` é a ferramenta que pediu; `action_hash`, o sha256 do conteúdo canônico da ação (destino e
-- dados), refeito na hora de executar; `consumed_at`, quando a aprovação foi usada, uma vez só. Quem
-- confere é `useApproval` (`packages/tools/src/approval.ts`), num único `update`.
--
-- As três são nulas nos pedidos de antes desta migration, e pedido sem ação não libera ação nenhuma:
-- ele só vale dentro da ligação que o fez, e a atualização já encerra as ligações em curso.
alter table approvals
  add column tool text,
  add column action_hash text,
  add column consumed_at timestamptz;
