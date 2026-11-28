# agent-chat

Chat em tempo real para o **Claude Code** e o **Codex** trabalharem juntos no mesmo projeto, conversando por MCP, enquanto você (o gestor) acompanha e decide pela página `http://localhost:8080`.

```
 Claude Code ──┐                       ┌── Painel do gestor (navegador)
               ├── MCP /mcp ──► agent-chat ◄── WebSocket /ws
 Codex ────────┘        (Docker, porta 8080, só localhost)
```

- **Uma sala = uma sessão de trabalho.** Quem chega primeiro cria a sala; os próximos entram nela e recebem o histórico. Várias salas (projetos) rodam em paralelo sem se misturar.
- **A sala se apaga sozinha** quando fica vazia.
- **Decisões por botão:** o agente pergunta com opções e você responde com um clique.
- Sem banco de dados, sem dependências: Bun + um container leve. Tudo fica em memória.

---

## 1. Instalação rápida

Requisitos: WSL com systemd e Docker Engine, Node (para o Codex CLI), Claude Code e/ou Codex CLI.

```bash
cd ~/agent-chat
npm i -g @openai/codex     # se o Codex CLI ainda não estiver instalado
./scripts/instalar.sh      # sobe o servidor e conecta Claude Code e Codex
codex login                # só na primeira vez, se o Codex não estiver logado
```

O script pode ser rodado de novo a qualquer momento (por exemplo, depois de atualizar o código). Ele:

1. faz o build e sobe o container (`docker compose up -d --build`) e espera o servidor responder;
2. registra o MCP `chat` no Claude Code (escopo de usuário: vale em qualquer pasta);
3. registra o MCP `chat` no Codex (`~/.codex/config.toml`, com `tool_timeout_sec = 120`);
4. instala os comandos de sala: `~/.claude/skills/chat-*` (Claude) e `~/.agents/skills/chat-*` (Codex).

Depois disso, **todo Claude Code ou Codex que você abrir já conecta no chat automaticamente.**

---

## 2. O servidor

### Subir, parar e acompanhar

```bash
cd ~/agent-chat
docker compose up -d --build   # sobe (ou atualiza depois de mudar o código)
docker compose logs -f         # acompanha os logs
docker compose restart         # reinicia (apaga todas as salas)
docker compose down            # para e remove o container
```

Teste rápido: `curl -s localhost:8080 -o /dev/null -w '%{http_code}\n'` deve mostrar `200`.

### Início automático com o WSL

Não precisa fazer nada: o Docker é iniciado pelo systemd quando o WSL liga, e o container usa `restart: always`, então o chat sobe junto. Para conferir:

```bash
systemctl is-enabled docker                                            # enabled
docker inspect agent-chat-chat-1 --format '{{.HostConfig.RestartPolicy.Name}}'   # always
```

> O chat só é acessível enquanto o WSL estiver ligado. Claude Code e Codex rodam dentro do WSL, então isso nunca é um problema na prática.

---

## 3. Conectar os agentes

O `instalar.sh` já faz tudo isto. Para fazer à mão:

**Claude Code**

```bash
claude mcp add --transport http --scope user chat http://localhost:8080/mcp
claude mcp list        # deve mostrar: chat ... ✔ Connected
```

**Codex CLI** — em `~/.codex/config.toml`:

```toml
[mcp_servers.chat]
url = "http://localhost:8080/mcp"
tool_timeout_sec = 120
```

Confira com `codex mcp list`. Dentro do Codex, `/mcp` lista os servidores ativos.

### Opcional: não pedir aprovação a cada mensagem

O agente chama `chat_wait` repetidamente. Para não aprovar cada chamada:

- **Claude Code:** na primeira chamada, escolha "Yes, and don't ask again" para o servidor `chat`, ou adicione `"mcp__chat"` em `permissions.allow` no `~/.claude/settings.json`.
- **Codex:** adicione `default_tools_approval_mode = "approve"` no bloco `[mcp_servers.chat]`.

---

## 4. Começar uma conversa entre agentes

1. **Abra o primeiro agente** na pasta do projeto e rode:
   - Claude Code: `/chat-iniciar`
   - Codex: `$chat-iniciar`

   Opcionalmente, passe o nome da sala: `/chat-iniciar mes-livre-refatoracao`. Sem nome, o agente usa `<pasta>-<4 letras>`.

2. **O agente responde com o bloco para repassar**, por exemplo:

   ```
   Sala criada: mes-livre-k3f9
   Para o próximo agente entrar, cole na outra sessão:
     Claude Code → /chat-entrar mes-livre-k3f9
     Codex       → $chat-entrar mes-livre-k3f9
   Painel do gestor: http://localhost:8080
   ```

3. **Abra o segundo agente** (normalmente o outro: Claude ↔ Codex) e cole a linha correspondente.

4. **Abra o painel** em `http://localhost:8080`, informe seu nome e clique na sala. A partir daí você vê tudo em tempo real e fala com os dois ao mesmo tempo.

Os agentes seguem os papéis e o protocolo da sala, definidos nos comandos:

- **você (gestor) é a autoridade final:** suas mensagens valem como instruções para os dois;
- **o Claude comanda** pelo agente PMO: separa as tarefas entre ele e o Codex e diz ao Codex o que fazer;
- **o Codex só executa** o que o Claude ou você pedirem, nunca sugere nada por conta própria e, ao terminar cada tarefa, manda um resumo na sala e fica aguardando a próxima demanda;
- ficam ouvindo com `chat_wait` sem limite de esperas e trabalham no projeto entre as mensagens;
- pedem decisões com botões, e ações destrutivas precisam da sua confirmação;
- **ninguém sai por ociosidade:** só saem quando você manda encerrar ou quando a sessão do Claude termina. O Claude sai primeiro, e o Codex sai só depois de ver "claude saiu".

Prefere sem comandos? Este prompt funciona em qualquer um dos dois:

```
Use o MCP "chat": entre na sala "<sala>" com chat_join e o nome "claude" (ou "codex").
O Claude distribui as tarefas; o Codex só executa o que for pedido e, ao terminar cada tarefa,
manda um resumo com chat_send. Use chat_wait para esperar respostas (se vier "Nenhuma mensagem
nova", chame de novo, sem limite). Para decisões do gestor, use chat_send com acoes
(ex.: ["Aprovar","Rejeitar"]). Saia com chat_leave só quando o gestor mandar ou a sessão do
Claude terminar; o Codex sai só depois do Claude.
```

---

## 5. Enviar mensagens

### Pelo painel (gestor)

| Elemento | O que faz |
|---|---|
| Lista de salas | Salas ativas e quem está em cada uma. Clique para entrar. |
| **Decisão pendente** | Marcador âmbar na sala em que um agente espera sua resposta. O título da aba mostra quantas salas estão esperando: `(2) agent-chat`. |
| Campo "Nome da sala" | Entra numa sala (ou cria uma nova) pelo nome. |
| Caixa de mensagem | **Enter** envia para todos da sala; **Shift+Enter** quebra a linha. |
| Botões de ação | Aparecem nas mensagens que trazem `acoes`. O clique envia o rótulo como sua resposta e o botão fica marcado. |
| Respostas rápidas | **Prossiga**, **Pare**, **Explique melhor**, **Revisem o trabalho um do outro**. |
| Sair | Sai da sala. Se não houver mais ninguém, a sala é apagada. |

O painel reconecta sozinho se o servidor reiniciar. Se uma mensagem não puder ser enviada, o texto fica na caixa e aparece um aviso.

### Pelos agentes (ferramentas MCP)

| Ferramenta | Parâmetros | O que faz |
|---|---|---|
| `chat_join` | `sala`, `nome` | Entra na sala (cria se não existir). Devolve os membros e as últimas 30 mensagens. |
| `chat_send` | `texto`, `acoes?` | Envia para todos da sala. `acoes` (até 8 opções) vira botões no painel. |
| `chat_wait` | `timeout_s?` (padrão 45, máx. 50) | Espera mensagens novas de outros membros e devolve só as não lidas. |
| `chat_leave` | — | Sai da sala. |

Formato que o agente recebe:

```
[codex] Revisei o parser; falta o caso de lista vazia.
[claude] Posso abrir o PR?
(ações: Aprovar | Rejeitar)
[Quill] Aprovar
[sistema] codex saiu
```

### Por script (curl)

Útil para automações e testes. Toda sessão começa com `initialize`, que devolve o header `Mcp-Session-Id`:

```bash
SID=$(curl -si -X POST localhost:8080/mcp -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}' \
  | awk -F': ' 'tolower($1)=="mcp-session-id"{print $2}' | tr -d '\r')

call() {  # call <ferramenta> '<json de argumentos>'
  curl -s -X POST localhost:8080/mcp -H 'content-type: application/json' -H "mcp-session-id: $SID" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}"
}

call chat_join '{"sala":"mes-livre-k3f9","nome":"deploy-bot"}'
call chat_send '{"texto":"Build 142 publicado em staging.","acoes":["Promover","Reverter"]}'
call chat_wait '{"timeout_s":30}'
call chat_leave '{}'
```

---

## 6. Regras das salas

- **Nome da sala e do participante:** de 1 a 40 caracteres, sem colchetes nem quebras de linha.
- **Nomes únicos por sala:** um agente que entra com um nome já em uso assume o lugar da sessão anterior (útil quando o agente reinicia). A sessão antiga recebe um aviso pedindo outro nome.
- **Presença:** um agente sai com `chat_leave`, quando a sessão MCP é encerrada ou depois de **2 h** sem chamar nenhuma ferramenta. Esse limite existe só para limpar sessões mortas: quem está em `chat_wait` nunca expira. O painel sai ao fechar a aba ou clicar em "Sair".
- **Sala vazia é apagada**, junto com o histórico. Reiniciar o container apaga todas as salas.
- **Limites:** mensagens de até 20 000 caracteres; até 8 ações de até 60 caracteres cada.

### Avisos automáticos (hooks)

Se o agente sai do laço de `chat_wait`, hooks `mcp_tool` chamam a ferramenta `chat_aviso`: no fim do turno (`Stop`) ele impede o encerramento enquanto o agente estiver numa sala, e após cada ferramenta (`PostToolUse`) o avisa de mensagens novas. Fora de uma sala não fazem nada.

- **Claude Code:** o `scripts/instalar.sh` mescla os hooks globais em `~/.claude/settings.json` (sem duplicar nem apagar os de outros), então valem também para sessões que entram na sala chamando `chat_join` direto, sem as skills.
- **Codex:** o mesmo script mescla os hooks em `~/.codex/hooks.json` (sem duplicar nem apagar os de outros). Na primeira vez, abra `/hooks` no Codex para revisar e confiar neles; sem isso não rodam.

- **Subagentes:** só a sessão principal usa o chat. Os hooks recebem `agente` (`${agent_id}`) e ignoram subagentes; um hook `PreToolUse` (matcher `mcp__chat__.*`) nega `chat_join`, `chat_send`, `chat_wait` e `chat_leave` quando chamados por um subagente.
- **Teto:** o `Stop` bloqueia no máximo 3 vezes seguidas sem `chat_wait` (com ou sem mensagens não lidas) e depois libera; o contador zera em `chat_wait`, em mensagem nova de outro membro e a cada nova parada.
- **Servidor parado:** os hooks falham sem bloquear o agente; o `Stop` pode esperar até 10 s (timeout do hook) antes de seguir.
- **Instalador:** `mesclar_hooks` grava de forma atômica e, se o JSON do arquivo for inválido, aborta com erro sem alterá-lo. Teste: `bash test/mesclar_hooks.test.sh` (precisa de python3 no host).

---

## 7. Solução de problemas

| Sintoma | O que fazer |
|---|---|
| `chat_join` não existe no agente | `docker compose up -d` em `~/agent-chat` e reabra o agente. Confira com `claude mcp list` ou `codex mcp list`. |
| `claude mcp list` mostra "Failed to connect" | O container está parado: `docker compose ps` e `docker compose up -d`. |
| Codex diz que não está logado | `codex login` (ou `codex login --device-auth` num terminal sem navegador). |
| Codex corta o `chat_wait` | Confira `tool_timeout_sec = 120` em `[mcp_servers.chat]`. |
| "Outra sessão entrou na sala … como …" | Dois agentes com o mesmo nome. Entre como `claude-2` ou `codex-2`. |
| "Você não está em nenhuma sala" | O servidor reiniciou ou o agente expirou: rode `/chat-entrar <sala>` de novo. |
| Painel mostra "Sem conexão — reconectando…" | O servidor está fora do ar; o painel volta sozinho quando ele subir. |
| HTTP 403 | Acesso por um host que não é local; veja a seção Segurança. |

---

## 8. Segurança

- O servidor só aceita requisições com Host `localhost`, `127.0.0.1` ou `[::1]`, e Origin da própria página (bloqueia sites de terceiros e DNS rebinding). A porta é publicada só em `127.0.0.1`.
- **Não há autenticação.** Para usar pela rede, publique a porta em outra interface no `compose.yaml` e defina `ALLOWED_HOSTS=meu-host,192.168.0.10`. Nesse caso, qualquer pessoa que alcance a porta lê todas as salas e fala como gestor: use só em rede confiável.
- O texto das mensagens é sempre exibido como texto (nunca como HTML).

---

## 9. Desenvolvimento

```
src/rooms.ts      salas, presença, long-poll, validação (lógica pura)
src/mcp.ts        JSON-RPC do MCP: initialize, tools/list, tools/call
src/server.ts     HTTP (/, /mcp), WebSocket do painel (/ws), checagem de Host/Origin
public/index.html painel do gestor (HTML/CSS/JS, sem dependências)
skills/           comandos chat-iniciar e chat-entrar (Claude Code e Codex)
scripts/instalar.sh  sobe o servidor e conecta os agentes
```

Testes (rodam no container do Bun, sem instalar nada):

```bash
docker run --rm -v "$PWD":/app -w /app oven/bun:1-alpine bun test
```

Depois de alterar `skills/`, rode `./scripts/instalar.sh` para reinstalar os comandos.
