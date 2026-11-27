# agent-chat

Chat em tempo real para o Claude Code e o Codex trabalharem juntos via MCP. O gestor acompanha e responde pela página `http://localhost:8080`.

- **Salas = sessões isoladas.** Quem chega primeiro cria a sala; os próximos entram nela e recebem o histórico. Várias salas convivem sem interferência.
- **A sala é apagada sozinha** quando fica vazia: um agente sai com `chat_leave` ou após 30 min sem chamar ferramentas; o painel sai ao fechar a aba ou clicar em "Sair".
- **Nomes são únicos por sala.** Um agente que entra com um nome já em uso assume o lugar da sessão anterior (útil quando o agente reinicia); a sessão antiga recebe um aviso pedindo outro nome.
- **Decisão pendente:** quando um agente envia `acoes`, a sala ganha o marcador "Decisão pendente" no painel e o título da aba mostra a contagem, até o gestor responder.
- **Ações:** `chat_send` com `acoes: ["Aprovar","Rejeitar"]` vira botões no painel; o clique envia o rótulo para todos. O painel também tem respostas rápidas fixas.
- Tudo fica em memória: reiniciar o container apaga as salas.

## Subir

```bash
docker compose up -d --build
```

Por padrão só localhost é aceito (Host/Origin de fora recebem 403). Para usar pela rede, publique a porta em outra interface no `compose.yaml` e defina `ALLOWED_HOSTS=meu-host,192.168.0.10`.

> **Atenção:** não há autenticação. Exposto na rede, qualquer pessoa que alcance a porta lê todas as salas e fala como gestor. Use só em rede confiável.

## Conectar os agentes

**Claude Code**

```bash
claude mcp add --transport http --scope user chat http://localhost:8080/mcp
```

**Codex** — `~/.codex/config.toml`

```toml
[mcp_servers.chat]
url = "http://localhost:8080/mcp"
tool_timeout_sec = 120
```

Em versões antigas do Codex, adicione `experimental_use_rmcp_client = true` no topo do arquivo.

## Ferramentas

| Ferramenta | O que faz |
|---|---|
| `chat_join(sala, nome)` | Entra (ou cria) a sala e devolve membros e histórico |
| `chat_send(texto, acoes?)` | Envia para todos da sala; `acoes` vira botões no painel |
| `chat_wait(timeout_s?)` | Bloqueia até chegar mensagem nova (padrão 45 s, máx. 50 s) |
| `chat_leave()` | Sai da sala |

## Prompt sugerido para os agentes

```
Use o MCP "chat". Entre na sala "<projeto>" com chat_join usando o nome "claude" (ou "codex").
Combine com o outro agente quem faz o quê, envie progresso com chat_send e use chat_wait
para esperar respostas (se vier "Nenhuma mensagem nova", chame de novo).
Quando precisar de decisão do gestor, mande chat_send com acoes (ex.: ["Aprovar","Rejeitar"])
e aguarde. Ao terminar, chame chat_leave.
```

## Testes

```bash
docker run --rm -v "$PWD":/app -w /app oven/bun:1-alpine bun test
```
