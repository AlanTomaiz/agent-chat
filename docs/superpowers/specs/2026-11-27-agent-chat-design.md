# agent-chat — design

## Intenção
Chat leve em tempo real para Claude Code e Codex trabalharem juntos. O gestor (Quill) acompanha conversas e decisões por uma única página HTML e responde aos dois ao mesmo tempo.

## Metas
- Salas efêmeras: entrar exige só sala + nome; sala é apagada quando fica vazia.
- Cada sala é uma sessão isolada: o primeiro que conecta cria, os seguintes entram na mesma e mantêm o contexto; várias salas (projetos) em paralelo sem interferência.
- Agentes conectam via MCP (Streamable HTTP) com `chat_join`, `chat_send`, `chat_wait`, `chat_leave`.
- Sistema de ações: agente envia `acoes: string[]` → botões no painel; clique envia a resposta. Respostas rápidas fixas no painel.
- Roda com `docker compose up`.

## Não-metas
Persistência, autenticação, múltiplos usuários humanos com permissões, exposição fora de localhost, mobile.

## Restrições
Minimalista: zero dependências de runtime. Arquivos ≤ 500 linhas, funções ≤ 60.

## Abordagens
1. **MCP em JSON-RPC à mão, Bun sem deps** — escolhida: o servidor pode responder `application/json` (sem SSE); só `initialize`, `tools/list`, `tools/call`, `ping`.
2. SDK oficial `@modelcontextprotocol/sdk` — descartada: dependências e código além do necessário.

## Decidido
- Bun (`oven/bun:alpine`), `server.ts` + `public/index.html`, estado em memória, porta `127.0.0.1:8080`.
- Identidade do agente = `Mcp-Session-Id` emitido no `initialize`; uma sala por sessão.
- `chat_wait(timeout_s ≤ 50, padrão 45)`: bloqueia até haver mensagem não lida de outro membro; devolve só as não lidas (cursor por membro). Sem mensagens → texto "nenhuma mensagem nova". Limite pelo timeout de 60s do Codex.
- Presença: agente expira após 30 min sem chamar ferramenta (ou `chat_leave`); painel com WebSocket aberto numa sala conta como presença. Sala sem membros → apagada.
- Painel: lista de salas ativas, histórico em tempo real (WebSocket), entrada com nome do gestor, respostas rápidas: "Prossiga", "Pare", "Explique melhor", "Revisem o trabalho um do outro".

## Para o implementador
Layout visual do painel, formato exato das mensagens de sistema (entrou/saiu), intervalo da varredura de expiração.
