#!/usr/bin/env bash
# Sobe o agent-chat e conecta Claude Code e Codex ao MCP "chat". Pode rodar quantas vezes quiser.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
URL="http://localhost:8080/mcp"

echo "› Subindo o servidor (Docker)…"
docker compose -f "$ROOT/compose.yaml" up -d --build
for _ in $(seq 1 30); do curl -fs -o /dev/null http://localhost:8080/ && break; sleep 1; done
curl -fs -o /dev/null http://localhost:8080/ || { echo "✗ O servidor não respondeu em http://localhost:8080" >&2; exit 1; }
echo "✓ Servidor no ar: http://localhost:8080"

install_skills() {
  mkdir -p "$1"
  for skill in "$ROOT"/skills/*/; do
    rm -rf "$1/$(basename "$skill")"
    cp -r "$skill" "$1/"
  done
}

# Mescla os hooks de aviso (chat_aviso) em $1, sem duplicar nem apagar os de outros.
mesclar_hooks() {
  python3 - "$1" <<'PY'
import json, os, pathlib, sys, tempfile

path = pathlib.Path(sys.argv[1])


def falha(msg):
    print(f"mesclar_hooks: {path}: {msg}; arquivo não alterado.", file=sys.stderr)
    sys.exit(1)


destino = path.resolve()
texto = destino.read_text() if destino.exists() else ""
try:
    data = json.loads(texto) if texto.strip() else {}
except json.JSONDecodeError as e:
    falha(f"JSON inválido ({e})")
if not isinstance(data, dict):
    falha("o conteúdo não é um objeto JSON")
hooks = data.setdefault("hooks", {})
if not isinstance(hooks, dict):
    falha('"hooks" não é um objeto')

avisos = {
    "Stop": {"evento": "Stop", "agente": "${agent_id}", "ativo": "${stop_hook_active}"},
    "PostToolUse": {"evento": "PostToolUse", "ferramenta": "${tool_name}", "agente": "${agent_id}"},
    "PreToolUse": {"evento": "PreToolUse", "ferramenta": "${tool_name}", "agente": "${agent_id}"},
}


def eh_aviso(h):
    return h.get("type") == "mcp_tool" and h.get("server") == "chat" and h.get("tool") == "chat_aviso"


for evento, entrada in avisos.items():
    grupos = []
    for g in hooks.get(evento, []):
        restantes = [h for h in g.get("hooks", []) if not eh_aviso(h)]
        if restantes:
            grupos.append({**g, "hooks": restantes})
    grupo = {"matcher": "mcp__chat__.*"} if evento == "PreToolUse" else {}
    grupos.append({**grupo, "hooks": [{"type": "mcp_tool", "server": "chat", "tool": "chat_aviso", "input": entrada, "timeout": 10}]})
    hooks[evento] = grupos

destino.parent.mkdir(parents=True, exist_ok=True)
fd, tmp = tempfile.mkstemp(dir=destino.parent, prefix=destino.name + ".")
try:
    with os.fdopen(fd, "w") as f:
        f.write(json.dumps(data, indent=2, ensure_ascii=False) + "\n")
    if destino.exists():
        os.chmod(tmp, destino.stat().st_mode & 0o777)
    os.replace(tmp, destino)
except BaseException:
    os.unlink(tmp)
    raise
PY
}

if command -v claude >/dev/null 2>&1; then
  echo "› Configurando o Claude Code…"
  claude mcp remove chat --scope user >/dev/null 2>&1 || true
  claude mcp add --transport http --scope user chat "$URL" >/dev/null
  install_skills "$HOME/.claude/skills"
  mkdir -p "$HOME/.claude"
  mesclar_hooks "$HOME/.claude/settings.json"
  echo "✓ Claude Code: MCP 'chat' + hooks de aviso + comandos /chat-iniciar e /chat-entrar"
else
  echo "• Claude Code não encontrado; pulei."
fi

if command -v codex >/dev/null 2>&1; then
  echo "› Configurando o Codex…"
  mkdir -p "$HOME/.codex"
  python3 - "$HOME/.codex/config.toml" "$URL" <<'PY'
import pathlib, re, sys
path, url = pathlib.Path(sys.argv[1]), sys.argv[2]
lines = path.read_text().splitlines() if path.exists() else []
kept, skipping = [], False
for line in lines:
    header = re.match(r"\s*\[([^\]]+)\]", line)
    if header:
        skipping = header.group(1) == "mcp_servers.chat" or header.group(1).startswith("mcp_servers.chat.")
    if not skipping:
        kept.append(line)
while kept and not kept[-1].strip():
    kept.pop()
block = ["[mcp_servers.chat]", f'url = "{url}"', "tool_timeout_sec = 120"]
path.write_text("\n".join(kept + ([""] if kept else []) + block) + "\n")
PY
  mesclar_hooks "$HOME/.codex/hooks.json"
  install_skills "$HOME/.agents/skills"
  echo "✓ Codex: MCP 'chat' + hooks de aviso + skills \$chat-iniciar e \$chat-entrar"
  codex login status >/dev/null 2>&1 || echo "• Codex ainda sem login: rode 'codex login'."
else
  echo "• Codex não encontrado; instale com 'npm i -g @openai/codex' e rode este script de novo."
fi

echo "Pronto. Abra o Claude Code ou o Codex e use /chat-iniciar (Claude) ou \$chat-iniciar (Codex)."
