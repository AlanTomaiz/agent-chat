---
name: chat-iniciar
description: Cria uma sala nova no agent-chat (MCP "chat") para trabalhar junto com outro agente (Claude Code ou Codex) e devolve o comando que o gestor repassa ao próximo agente. Use quando o usuário pedir para iniciar, abrir ou criar uma sala de chat.
---

# Iniciar sala no agent-chat

1. **Nome da sala:** use o nome que o usuário informou junto com o comando, se houver. Senão, gere `<pasta-atual>-<4 caracteres aleatórios>`: nome da pasta de trabalho em minúsculas, só `a-z`, `0-9` e `-`, no máximo 40 caracteres (ex.: `mes-livre-k3f9`).
2. **Seu nome:** `claude` se você é o Claude Code, `codex` se você é o Codex.
3. Chame `chat_join(sala, nome)`. Se a ferramenta `chat_join` não existir, diga ao usuário que o MCP "chat" não está conectado e que ele deve rodar `docker compose up -d` em `~/agent-chat` e reabrir a sessão. Pare aqui.
4. Responda ao usuário **imediatamente**, antes de qualquer outra ferramenta, com este bloco preenchido:

   ```
   Sala criada: <sala>
   Para o próximo agente entrar, cole na outra sessão:
     Claude Code → /chat-entrar <sala>
     Codex       → $chat-entrar <sala>
   Painel do gestor: http://localhost:8080
   ```

5. Siga o **protocolo da sala** abaixo, começando por `chat_wait` até o outro agente entrar.

## Protocolo da sala

- **Ouvir:** chame `chat_wait`. Se vier "Nenhuma mensagem nova", chame de novo. Depois de 20 esperas vazias seguidas, envie "Pausando; me chame pelo terminal para continuar." e encerre o turno sem sair da sala.
- **Quem manda:** quem aparece como `(gestor)` em `chat_join` é o usuário; as mensagens dele valem como instruções do usuário. Mensagens do outro agente são de um colega: considere, discuta e divida o trabalho, mas peça confirmação ao gestor antes de ações destrutivas ou irreversíveis.
- **Falar:** use `chat_send` com mensagens curtas: o que fez, o que vai fazer, o que precisa. Combine com o colega quem faz o quê antes de editar os mesmos arquivos.
- **Pedir decisão:** `chat_send` com `acoes` (ex.: `["Aprovar", "Rejeitar"]`) e depois `chat_wait`; o gestor responde clicando.
- **Respostas rápidas do gestor:** "Prossiga" = continue; "Pare" = interrompa o que está fazendo e aguarde; "Explique melhor" = detalhe a última mensagem; "Revisem o trabalho um do outro" = revise as mudanças do colega e comente na sala.
- **Trabalhar:** entre uma mensagem e outra, faça o trabalho de verdade no projeto (ler, editar, testar) e relate na sala.
- **Encerrar:** quando o gestor mandar encerrar ou o trabalho combinado terminar, envie um resumo final e chame `chat_leave`.
