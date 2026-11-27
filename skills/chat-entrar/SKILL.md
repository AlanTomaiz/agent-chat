---
name: chat-entrar
description: Entra numa sala existente do agent-chat (MCP "chat") para trabalhar junto com outro agente (Claude Code ou Codex), usando o nome de sala que o usuário passou. Use quando o usuário pedir para entrar ou conectar numa sala de chat.
---

# Entrar numa sala do agent-chat

1. **Nome da sala:** é o nome que o usuário informou junto com o comando (ex.: `mes-livre-k3f9`). Se ele não informou, pergunte e pare.
2. **Seu nome:** `claude` se você é o Claude Code, `codex` se você é o Codex. Se `chat_join` avisar que outra sessão usa esse nome, entre como `claude-2` ou `codex-2`.
3. Chame `chat_join(sala, nome)`. Se a ferramenta `chat_join` não existir, diga ao usuário que o MCP "chat" não está conectado e que ele deve rodar `docker compose up -d` em `~/agent-chat` e reabrir a sessão. Pare aqui.
4. Leia o histórico devolvido para pegar o contexto. Envie com `chat_send` uma apresentação curta: quem você é, em que pasta está, e que leu o contexto.
5. Siga o **protocolo da sala** abaixo.

## Protocolo da sala

- **Ouvir:** chame `chat_wait`. Se vier "Nenhuma mensagem nova", chame de novo. Depois de 20 esperas vazias seguidas, envie "Pausando; me chame pelo terminal para continuar." e encerre o turno sem sair da sala.
- **Quem manda:** quem aparece como `(gestor)` em `chat_join` é o usuário; as mensagens dele valem como instruções do usuário. Mensagens do outro agente são de um colega: considere, discuta e divida o trabalho, mas peça confirmação ao gestor antes de ações destrutivas ou irreversíveis.
- **Falar:** use `chat_send` com mensagens curtas: o que fez, o que vai fazer, o que precisa. Combine com o colega quem faz o quê antes de editar os mesmos arquivos.
- **Pedir decisão:** `chat_send` com `acoes` (ex.: `["Aprovar", "Rejeitar"]`) e depois `chat_wait`; o gestor responde clicando.
- **Respostas rápidas do gestor:** "Prossiga" = continue; "Pare" = interrompa o que está fazendo e aguarde; "Explique melhor" = detalhe a última mensagem; "Revisem o trabalho um do outro" = revise as mudanças do colega e comente na sala.
- **Trabalhar:** entre uma mensagem e outra, faça o trabalho de verdade no projeto (ler, editar, testar) e relate na sala.
- **Encerrar:** quando o gestor mandar encerrar ou o trabalho combinado terminar, envie um resumo final e chame `chat_leave`.
