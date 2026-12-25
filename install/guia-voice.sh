#!/usr/bin/env bash
# Atualiza uma instalação Guia Mais construída do código, sem alterar banco ou domínio.
source "$(dirname "${BASH_SOURCE[0]}")/_common.sh"
require_install
[ "$(env_get "$ENV_FILE" DESKVOICE_VERSION)" = local ] || die "Esta instalação não foi construída do código local." "Use a instalação da branch feat/guia-tandi com --build."
[ -z "$(foreign_install_dir)" ] || die "Outra pasta é dona desta instalação." "Execute na pasta que instalou o Guia Mais."
docker network inspect deskvoice_internal >/dev/null || die "Rede do Guia Mais não encontrada." "Confira docker network ls."
docker exec ollama ollama list | grep -q 'qwen2.5:3b' || die "Qwen ainda não está instalado." "docker exec ollama ollama pull qwen2.5:3b"
step "Fazendo backup e conferindo"
bash "$KIT_DIR/backup.sh"
step "Construindo Whisper e Piper locais (pode levar alguns minutos)"
docker build -t guia-mais-speech:1 "$DEPLOY_DIR/guia-speech"
if docker container inspect guia-speech >/dev/null 2>&1; then
  [ "$(docker inspect --format '{{index .Config.Labels "guia.mais"}}' guia-speech)" = speech ] || die "Já existe um contêiner com esse nome, não criado pelo Guia Mais." "Confira docker ps -a."
  docker rm -f guia-speech >/dev/null
fi
docker run -d --name guia-speech --label guia.mais=speech --restart unless-stopped \
  --network deskvoice_internal --memory=2300m --cpus=1.5 --cap-drop ALL \
  --security-opt no-new-privileges --log-opt max-size=10m --log-opt max-file=3 guia-mais-speech:1
step "Aguardando os dois modelos de voz carregarem"
ready=0
for i in $(seq 1 60); do
  if docker exec guia-speech python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/health',timeout=2).read()" >/dev/null 2>&1; then ready=1; break; fi
  sleep 3
done
[ "$ready" = 1 ] || { docker logs --tail 40 guia-speech; die "Voz local não ficou pronta." "Confira os logs acima; o painel antigo não foi trocado."; }
ok "Whisper e Piper prontos"
step "Construindo o painel e o serviço de chamadas"
dc build panel voice
step "Recriando somente painel e voz (chamadas em andamento serão interrompidas)"
dc up -d --no-deps --wait panel voice
step "Conferindo comunicação da aplicação com a voz local e o Ollama"
for service in panel voice; do
  dc exec -T "$service" node -e "Promise.all([fetch('http://guia-speech:8080/health').then(r=>{if(!r.ok)throw Error('speech');return r.json()}),fetch('http://ollama:11434/v1/models').then(r=>{if(!r.ok)throw Error('ollama');return r.json()})]).then(([s,o])=>{if(!s.ready||!o.data.some(m=>m.id==='qwen2.5:3b'))throw Error('model');console.log('MODELOS LOCAIS OK')}).catch(e=>{console.error(e.message);process.exit(1)})"
done
ok "Voz local instalada. No painel, atualize a lista Ollama e configure o Pipeline: Whisper (local), Ollama qwen2.5:3b, Piper (local)."
