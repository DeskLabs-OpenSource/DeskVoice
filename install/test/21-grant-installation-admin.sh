#!/usr/bin/env bash
# grant-installation-admin.sh: chama o comando no serviço migrate, barra o e-mail ruim antes do
# Docker e só dá a marca com a organização de onde a conta veio confirmada (`--org`).
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
fake_install
source "$KIT/_common.sh"; set +e; trap - ERR

calls() { cat "$FAKE_DIR/calls.log"; }
grant_calls() { grep -c "run grant-installation-admin" "$FAKE_DIR/calls.log"; }

# Com --org: uma chamada só, com o e-mail e a organização.
: > "$FAKE_DIR/calls.log"; rm -f "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "Clínica Aurora" 2>&1)"
equal "marca dada sai com zero" 0 "$?"
contains "diz que a conta passou a administrar" "$out" "passou a administrar a instalação"
contains "chama o comando no serviço migrate" "$(calls)" "run --rm -T migrate pnpm --filter @deskvoice/routines run grant-installation-admin"
contains "passa o e-mail e a organização" "$(calls)" "--email dono@empresa.com.br --org Clínica Aurora"
equal "com --org, uma chamada só" 1 "$(grant_calls)"

# O --org pode vir antes do e-mail.
: > "$FAKE_DIR/calls.log"
out="$(bash "$KIT/grant-installation-admin.sh" --org "Clínica Aurora" dono@empresa.com.br 2>&1)"
equal "--org antes do e-mail também vale" 0 "$?"
contains "--org antes do e-mail: passa os dois" "$(calls)" "--email dono@empresa.com.br --org Clínica Aurora"

# A organização não confere: o comando sai com 4, e o script diz que nada mudou.
: > "$FAKE_DIR/calls.log"; echo 4 > "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "Outra" 2>&1)"
equal "organização que não confere sai com erro" 1 "$?"
contains "organização que não confere: nada foi alterado" "$out" "A organização não confere com a de onde a conta veio"
lacks "organização que não confere: não diz que deu a marca" "$out" "passou a administrar"

# Sem --org e sem terminal: mostra o cartão (a saída do comando), para e diz como passar o --org.
: > "$FAKE_DIR/calls.log"; echo 5 > "$FAKE_DIR/grant_exits"
printf 'Conta dono@empresa.com.br\n  Veio da organização Clínica Aurora\n' > "$FAKE_DIR/grant_output"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br 2>&1)"
equal "sem --org e sem terminal sai com erro" 1 "$?"
contains "sem --org: mostra o cartão da conta" "$out" "Veio da organização Clínica Aurora"
contains "sem --org: diz como passar a organização" "$out" "--org \"Nome da organização\""
lacks "sem --org: não diz que deu a marca" "$out" "passou a administrar"
equal "sem --org: só a chamada do cartão" 1 "$(grant_calls)"
lacks "sem --org: a chamada do cartão não leva --org" "$(calls)" "--org"
rm -f "$FAKE_DIR/grant_output"

# Sem --org, a conta já administrava: o comando sai com 3 e o script não pergunta nada.
: > "$FAKE_DIR/calls.log"; echo 3 > "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br 2>&1)"
equal "conta que já administrava sai com zero" 0 "$?"
contains "conta que já administrava: nada foi alterado" "$out" "já administrava a instalação"

# Conta sem nenhuma organização: o comando sai com 6.
: > "$FAKE_DIR/calls.log"; echo 6 > "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "Clínica Aurora" 2>&1)"
equal "conta sem organização sai com erro" 1 "$?"
contains "conta sem organização: diz o motivo" "$out" "não participa de nenhuma organização"

# --org vazio não chama o comando.
: > "$FAKE_DIR/calls.log"; rm -f "$FAKE_DIR/grant_exits"
out="$(bash "$KIT/grant-installation-admin.sh" dono@empresa.com.br --org "  " 2>&1)"
equal "--org vazio sai com erro" 1 "$?"
lacks "--org vazio: não chama o comando" "$(calls)" "grant-installation-admin"

: > "$FAKE_DIR/calls.log"
out="$(bash "$KIT/grant-installation-admin.sh" isto-nao-e-email 2>&1)"
equal "e-mail inválido sai com erro" 1 "$?"
lacks "e-mail inválido: não chama o comando" "$(calls)" "grant-installation-admin"

out="$(bash "$KIT/grant-installation-admin.sh" 2>&1)"
equal "sem e-mail e sem terminal sai com erro" 1 "$?"
contains "sem e-mail: diz como passar" "$out" "Passe o e-mail como argumento"

out="$(bash "$KIT/grant-installation-admin.sh" --help 2>&1)"
equal "--help sai com zero" 0 "$?"
contains "--help conta a confirmação da organização" "$out" "--org"

finish
