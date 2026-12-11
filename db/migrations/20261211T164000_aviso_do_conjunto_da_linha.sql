-- O aviso do conjunto liberado da linha (o nome que não resolve, "recusa tudo até o nome resolver",
-- "só os Endereços extras até o nome resolver", nome acima do teto) ganha coluna própria. Antes ele
-- vivia em `last_error`, o campo da saúde da linha, e a conferência seguinte o apagava: depois de
-- uma recarga ou de o provedor cair, a linha aparecia "ok" por alguns minutos.
-- Só quem calcula o conjunto escreve aqui: o processo de voz, e o painel ao trocar o `host` ou o
-- modo (zera junto com as outras colunas do conjunto). Nulo é sem aviso.
-- Sem preenchimento: o processo de voz aplica as linhas na partida e grava a coluna.
alter table trunks add column inbound_warning text;
