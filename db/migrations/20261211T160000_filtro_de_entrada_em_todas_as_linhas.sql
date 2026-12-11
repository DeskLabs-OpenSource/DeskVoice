-- O filtro de entrada vale para toda linha (R14, contrato 11, revisto em 11/12/2026). Nenhum
-- caminho lê mais `trunks.inbound_filter` para decidir: o arquivo de troncos escreve o `deny` em todo
-- endpoint. A coluna fica, ligada em toda linha, para que quem voltar a uma versão anterior continue
-- com o filtro ligado. Apagá-la fica para outra mudança.
update trunks set inbound_filter = true where inbound_filter = false;
