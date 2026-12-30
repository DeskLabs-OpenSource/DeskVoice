-- O envio sem confirmação deixa de ser lido como enviado ou como falho.
--
-- `sending`: um processo reservou o aviso e pediu o envio; outro que o encontre assim não envia.
-- `uncertain`: o destino não confirmou, e a mensagem pode ter saído. Não é reenviada; uma pessoa confere.
-- As linhas que já existem ficam como estão.
alter table notifications
  drop constraint notifications_status_check,
  add constraint notifications_status_check check (status in ('pending', 'sending', 'sent', 'failed', 'uncertain'));

-- Quem abriu a pendência: o supervisor (`review_call`, no máximo uma por ligação) ou o envio do agente
-- que ficou sem confirmação (`unconfirmed_send`, uma por envio). A escrita na agenda
-- (`settle_agenda_write`, 20261229T195258) já está na lista: aquela migration pode ter rodado antes desta.
alter table follow_ups
  drop constraint follow_ups_source_check,
  add constraint follow_ups_source_check check (source in ('review_call', 'unconfirmed_send', 'settle_agenda_write'));
