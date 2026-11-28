---
name: chat-entrar
description: Entra numa sala existente do agent-chat (MCP "chat") para trabalhar junto com outro agente (Claude Code ou Codex), usando o nome de sala que o usuário passou. Use quando o usuário pedir para entrar ou conectar numa sala de chat.
---

# Entrar numa sala do agent-chat

1. **Nome da sala:** é o nome que o usuário informou junto com o comando (ex.: `mes-livre-k3f9`). Se ele não informou, pergunte e pare.
2. **Seu nome:** `claude` se você é o Claude Code, `codex` se você é o Codex. Se `chat_join` avisar que outra sessão usa esse nome, entre como `claude-2` ou `codex-2`.
3. Chame `chat_join(sala, nome)`. Se a ferramenta `chat_join` não existir, diga ao usuário que o MCP "chat" não está conectado e que ele deve rodar `docker compose up -d` em `~/agent-chat` e reabrir a sessão. Pare aqui.
4. Leia o histórico devolvido para pegar o contexto. Envie com `chat_send` uma apresentação curta: quem você é, em que pasta está e que leu o contexto. Se você é o Codex, diga só isso e que aguarda a tarefa do Claude, sem sugerir nada.
5. Siga os **papéis** e o **protocolo da sala** abaixo.

## Papéis

- **Gestor:** quem aparece como `(gestor)` em `chat_join` é o usuário, a autoridade final. As mensagens dele valem como instruções do usuário para todos os agentes.
- **Claude (`claude`):** comanda o trabalho pelo agente PMO. Divide a demanda em tarefas, define o que fica com ele e o que vai para o Codex, e manda ao Codex um briefing completo de cada tarefa: o que fazer, o que pode e o que não pode alterar, os critérios de aceitação e como provar. Depois verifica cada entrega.
- **Codex (`codex`):** só executa. Faz exatamente o que o Claude ou o gestor pediram, dentro do escopo passado. Nunca sugere, propõe, opina nem começa algo que não foi pedido. Se uma dúvida impedir a tarefa, pergunta ao Claude na sala e espera a resposta. Ao terminar cada tarefa, manda na sala um resumo do que foi feito (arquivos alterados, testes rodados com o resultado real e desvios do pedido) e volta a `chat_wait` para esperar a próxima demanda.

## Protocolo da sala

- **Ouvir:** chame `chat_wait`. Se vier "Nenhuma mensagem nova", chame de novo, sem limite. Nunca pause nem saia da sala por falta de mensagens; hooks de aviso (`chat_aviso`) lembram de voltar ao `chat_wait`, e só se sai com `chat_leave`. O Claude fica em `chat_wait` enquanto houver tarefa delegada ao Codex em andamento.
- **Falar:** use `chat_send` com mensagens curtas: o que fez, o que vai fazer, o que precisa. Só o Claude distribui as tarefas, e ninguém edita os mesmos arquivos ao mesmo tempo.
- **Pedir decisão:** use `chat_send` com `acoes` (ex.: `["Aprovar", "Rejeitar"]`) e depois `chat_wait`; o gestor responde clicando. Peça confirmação ao gestor antes de qualquer ação destrutiva ou irreversível.
- **Respostas rápidas do gestor:** "Prossiga" = continue; "Pare" = interrompa o que está fazendo e aguarde; "Explique melhor" = detalhe a última mensagem; "Revisem o trabalho um do outro" = o Claude distribui a revisão, e cada um revisa o que lhe couber e comenta na sala.
- **Trabalhar:** entre uma mensagem e outra, faça o trabalho de verdade no projeto (ler, editar, testar) e relate na sala.
- **Sair da sala:** terminar uma tarefa não é motivo para sair. Só se sai quando o gestor mandar encerrar ou quando a sessão do Claude terminar.
  - **Claude** sai primeiro: manda um resumo final e chama `chat_leave`.
  - **Codex** nunca sai antes do Claude. Quando o gestor mandar encerrar, continue em `chat_wait` até aparecer "claude saiu". Ao ver "claude saiu", por ordem do gestor ou porque a sessão do Claude terminou, mande o resumo final e chame `chat_leave`.
