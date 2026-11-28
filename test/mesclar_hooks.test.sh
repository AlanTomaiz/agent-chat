#!/usr/bin/env bash
# Testa mesclar_hooks (scripts/instalar.sh) em diretório temporário; precisa de bash e python3 no host.
# Rodar: bash test/mesclar_hooks.test.sh
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
eval "$(awk '/^mesclar_hooks\(\) \{/{f=1} f{print} f&&/^PY$/{getline; print; exit}' "$ROOT/scripts/instalar.sh")"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
fails=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1 (esperado '$2', obtido '$3')"; fails=$((fails + 1)); fi; }
py() { python3 -I -c "import json,sys; d=json.load(open(sys.argv[1])); $2" "$1"; }
CONTA='print(sum(1 for e in d["hooks"].values() for g in e for h in g["hooks"] if h.get("tool")=="chat_aviso"))'

f="$TMP/novo.json"; mesclar_hooks "$f"
check "arquivo inexistente é criado com 3 eventos" 3 "$(py "$f" "$CONTA")"
check "input inclui agente e ativo" "\${agent_id} \${stop_hook_active}" "$(py "$f" 'h=d["hooks"]["Stop"][0]["hooks"][0]["input"]; print(h["agente"], h["ativo"])')"

check "PreToolUse com matcher e agente" "mcp__chat__.* PreToolUse \${agent_id}" "$(py "$f" 'g=d["hooks"]["PreToolUse"][0]; i=g["hooks"][0]["input"]; print(g["matcher"], i["evento"], i["agente"])')"

mesclar_hooks "$f"
check "2ª execução não duplica" 3 "$(py "$f" "$CONTA")"

f="$TMP/misto.json"
echo '{"x":1,"hooks":{"Stop":[{"hooks":[{"type":"command","command":"outro"},{"type":"mcp_tool","server":"chat","tool":"chat_aviso","input":{}}]},{"hooks":[{"type":"mcp_tool","server":"chat","tool":"chat_aviso","input":{}}]}]}}' > "$f"
mesclar_hooks "$f"
check "grupo misto preserva hook de terceiro" outro "$(py "$f" 'print(d["hooks"]["Stop"][0]["hooks"][0]["command"])')"
check "grupo misto: avisos antigos saem, 1 por evento" 3 "$(py "$f" "$CONTA")"
check "grupo só de aviso vazio é descartado" 2 "$(py "$f" 'print(len(d["hooks"]["Stop"]))')"
check "outras chaves preservadas" 1 "$(py "$f" 'print(d["x"])')"

f="$TMP/ruim.json"; echo '{nao e json' > "$f"
mesclar_hooks "$f" 2>"$TMP/err"; rc=$?
check "JSON inválido sai com código != 0" 1 "$([ $rc -ne 0 ] && echo 1 || echo 0)"
check "JSON inválido não altera o arquivo" '{nao e json' "$(cat "$f")"
check "JSON inválido explica em stderr" 1 "$([ -s "$TMP/err" ] && echo 1 || echo 0)"

f="$TMP/hooksruim.json"; echo '{"hooks":[]}' > "$f"
mesclar_hooks "$f" 2>/dev/null; rc=$?
check "hooks não-dict sai com código != 0" 1 "$([ $rc -ne 0 ] && echo 1 || echo 0)"
check "hooks não-dict não altera o arquivo" '{"hooks":[]}' "$(cat "$f")"

f="$TMP/vazio.json"; : > "$f"
mesclar_hooks "$f"
check "arquivo vazio vira {} e recebe hooks" 3 "$(py "$f" "$CONTA")"

echo '{"hooks":{}}' > "$TMP/real.json"; ln -s real.json "$TMP/link.json"
mesclar_hooks "$TMP/link.json"
check "symlink é preservado" 1 "$([ -L "$TMP/link.json" ] && echo 1 || echo 0)"
check "symlink: alvo atualizado" 3 "$(py "$TMP/real.json" "$CONTA")"

[ "$fails" -eq 0 ] && echo "todos passaram" || { echo "$fails falha(s)"; exit 1; }
