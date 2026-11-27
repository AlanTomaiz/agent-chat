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

if command -v claude >/dev/null 2>&1; then
  echo "› Configurando o Claude Code…"
  claude mcp remove chat --scope user >/dev/null 2>&1 || true
  claude mcp add --transport http --scope user chat "$URL" >/dev/null
  install_skills "$HOME/.claude/skills"
  echo "✓ Claude Code: MCP 'chat' + comandos /chat-iniciar e /chat-entrar"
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
  install_skills "$HOME/.agents/skills"
  echo "✓ Codex: MCP 'chat' + skills \$chat-iniciar e \$chat-entrar"
  codex login status >/dev/null 2>&1 || echo "• Codex ainda sem login: rode 'codex login'."
else
  echo "• Codex não encontrado; instale com 'npm i -g @openai/codex' e rode este script de novo."
fi

echo "Pronto. Abra o Claude Code ou o Codex e use /chat-iniciar (Claude) ou \$chat-iniciar (Codex)."
