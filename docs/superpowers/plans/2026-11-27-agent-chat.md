# agent-chat Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chat em tempo real com salas efêmeras onde Claude Code e Codex conversam via MCP e o gestor acompanha/responde por uma página HTML.

**Architecture:** `RoomStore` (lógica pura, em memória) emite eventos; `mcp.ts` traduz JSON-RPC em chamadas ao store; `server.ts` (Bun.serve) expõe `/mcp`, `/ws` e `/`. O painel é um membro WebSocket como os agentes.

**Tech Stack:** Bun 1.x (TypeScript nativo, `bun:test`), sem dependências; Docker `oven/bun:1-alpine`.

**Spec:** `docs/superpowers/specs/2026-11-27-agent-chat-design.md`

## Global Constraints
- Zero dependências de runtime (`package.json` só com scripts e `@types/bun` em dev, se preciso).
- Arquivos ≤ 500 linhas (exceto testes), funções ≤ 60.
- Porta 8080, publicada como `127.0.0.1:8080:8080`.
- TTL do agente: 30 min (`ttlMs = 1_800_000`); `chat_wait` timeout padrão 45 s, máximo 50 s.
- Respostas rápidas do painel: "Prossiga", "Pare", "Explique melhor", "Revisem o trabalho um do outro".
- Testes rodam com: `docker run --rm -v "$PWD":/app -w /app oven/bun:1-alpine bun test`.
- Textos para o usuário em pt-BR.

## Review Focus
1. Long-poll de 50 s cortado pelo `idleTimeout` padrão de 10 s do Bun → `Bun.serve({ idleTimeout: 60 })`; coberto por asserção de config na Task 3.
2. Agente reinicia (nova sessão MCP) e reentra com o mesmo nome enquanto a sessão antiga ainda não expirou → a nova assume o nome, a antiga é removida sem apagar a sala (Task 1).
3. Texto de mensagem com HTML (`<img onerror>`) → painel renderiza só via `textContent` (Task 4).
4. Servidor reiniciado e cliente MCP envia `Mcp-Session-Id` desconhecido → tratado como sessão nova sem sala; tools respondem "use chat_join primeiro" (Task 2/3).
5. Entradas inválidas (sala/nome vazios ou > 40 chars, texto vazio ou > 20 000 chars, > 8 ações ou ação > 60 chars) → erro legível, nada gravado (Task 1).

---

### Task 1: RoomStore

**Files:**
- Create: `src/rooms.ts`, `package.json`, `tsconfig.json`
- Test: `test/rooms.test.ts`

**Interfaces:**
- Produces:
  ```ts
  type Kind = "agent" | "panel";
  type Message = { id: number; room: string; from: string; text: string; actions?: string[]; system?: boolean; at: number };
  type StoreEvent = { type: "message"; message: Message } | { type: "rooms" };
  class RoomStore {
    constructor(opts?: { ttlMs?: number; now?: () => number });
    join(memberId: string, room: string, name: string, kind: Kind): Message[]; // retorna histórico da sala
    leave(memberId: string): void;
    send(memberId: string, text: string, actions?: string[]): Message;
    wait(memberId: string, timeoutMs: number): Promise<Message[]>;
    touch(memberId: string): void;
    sweep(): void;
    roomOf(memberId: string): string | undefined;
    listRooms(): { name: string; members: { name: string; kind: Kind }[] }[];
    onEvent(cb: (e: StoreEvent) => void): void;
  }
  class ChatError extends Error {} // erros de validação/estado, mensagem pt-BR
  ```

- [ ] **Step 1: Write failing tests** in `test/rooms.test.ts`:
  - `join cria sala e emite mensagem de sistema "<nome> entrou"`; `listRooms()` contém a sala com o membro.
  - `send entrega para wait de outro membro`: A e B na sala; A `send("oi")`; `await B.wait(1000)` → `[{from:"A", text:"oi"}]`; segundo `wait(50)` → `[]` (cursor avança).
  - `wait não devolve as próprias mensagens nem as de sistema geradas por si`.
  - `wait resolve assim que chega mensagem` (promessa pendente, depois `send`, resolve antes do timeout).
  - `join não marca histórico anterior como não lido para quem entra`: histórico vem no retorno de `join`, `wait(50)` → `[]`.
  - `primeiro join cria a sala, segundo join com mesmo nome de sala entra nela` (um item em `listRooms()`, dois membros).
  - `salas isoladas`: mensagem em "proj-a" não aparece no `wait` de membro de "proj-b"; sair de "proj-a" não afeta "proj-b".
  - `actions` preservadas na mensagem.
  - `sala é apagada quando o último membro sai` (`listRooms()` vazia, evento `rooms` emitido).
  - `sweep expira agente após ttl mas não painel` (usar `now` falso: avança 1_800_001 ms).
  - `touch renova presença`.
  - `mesmo nome de agente na mesma sala substitui sessão antiga` (sala continua, um só membro com o nome).
  - `join em outra sala sai da anterior`.
  - Validação lança `ChatError`: sala/nome vazios ou > 40, texto vazio ou > 20000, > 8 ações, ação > 60; `send` sem join → `ChatError("use chat_join primeiro")`.
- [ ] **Step 2:** Rodar testes → FAIL (módulo inexistente).
- [ ] **Step 3: Implement `src/rooms.ts`.** `Map<room, {members:Set<id>, messages:Message[]}>`, `Map<id, {room,name,kind,lastSeen,cursor}>`, waiters `Map<id, resolve>`; id de mensagem global incremental; `cursor` = último id visto. Mensagens de sistema: "<nome> entrou" / "<nome> saiu" (from `"sistema"`).
- [ ] **Step 4:** Rodar testes → PASS.
- [ ] **Step 5:** `git commit -m "feat(rooms): store de salas efêmeras com presença e long-poll"`

### Task 2: MCP JSON-RPC

**Files:**
- Create: `src/mcp.ts`
- Test: `test/mcp.test.ts`

**Interfaces:**
- Consumes: `RoomStore`, `ChatError` (Task 1).
- Produces: `handleMcp(msg: unknown, sessionId: string, store: RoomStore): Promise<object | null>` — `null` para notificações (servidor responde 202). Aceita objeto único (batches não são necessários).

- [ ] **Step 1: Write failing tests:**
  - `initialize` → `result.protocolVersion` ecoa o do cliente (fallback `"2025-06-18"`), `capabilities.tools` existe, `serverInfo.name === "agent-chat"`, `instructions` explica o fluxo join → wait/send em loop.
  - `notifications/initialized` → `null`; `ping` → `result: {}`.
  - `tools/list` → nomes `["chat_join","chat_send","chat_wait","chat_leave"]` com `inputSchema` (join: `sala`,`nome` obrigatórios; send: `texto` obrigatório, `acoes` array opcional; wait: `timeout_s` number opcional).
  - `tools/call chat_join` → texto contém histórico e membros; `chat_send` + outra sessão `chat_wait` → texto `"[A] oi"`; mensagem com ações renderiza `"(ações: Sim | Não)"`.
  - `chat_wait` sem mensagens (timeout_s 0.05) → `"Nenhuma mensagem nova. Chame chat_wait de novo."`; `timeout_s: 999` é limitado a 50.
  - `ChatError` → `result.isError === true` com a mensagem; tool desconhecida → `isError`; método desconhecido → `error.code === -32601`.
  - Qualquer `tools/call` chama `store.touch(sessionId)`.
- [ ] **Step 2:** Rodar → FAIL.
- [ ] **Step 3: Implement `src/mcp.ts`.**
- [ ] **Step 4:** Rodar → PASS.
- [ ] **Step 5:** `git commit -m "feat(mcp): ferramentas chat_join/send/wait/leave via JSON-RPC"`

### Task 3: Servidor HTTP/WS + Docker

**Files:**
- Create: `src/server.ts`, `Dockerfile`, `compose.yaml`, `.dockerignore`
- Test: `test/server.test.ts`

**Interfaces:**
- Consumes: `RoomStore`, `handleMcp`.
- Produces: `startServer(port: number, store?: RoomStore): Server` (porta 0 nos testes); `import.meta.main` → `startServer(Number(process.env.PORT ?? 8080))`.
- Protocolo WS do painel (JSON): cliente→servidor `{type:"join",room,name}` | `{type:"send",text}` | `{type:"leave"}`; servidor→cliente `{type:"rooms",rooms}` (na conexão e a cada evento `rooms`), `{type:"history",room,messages}` (após join), `{type:"message",message}` (só da sala do socket), `{type:"error",error}`.

- [ ] **Step 1: Write failing tests** (servidor em porta 0):
  - `POST /mcp initialize sem sessão` → header `Mcp-Session-Id` presente; notificação → status 202.
  - `sessão desconhecida em tools/call chat_send` → `isError` "use chat_join primeiro".
  - `DELETE /mcp` com sessão → membro sai.
  - `GET /` → 200 `text/html`.
  - WS: painel faz join na sala "dev", agente MCP `chat_send` → painel recebe `{type:"message"}`; painel `send` → `chat_wait` do agente recebe; fechar WS remove o painel (sala some se vazia).
  - `idleTimeout` do servidor ≥ 60 (asserção sobre a config exportada `SERVER_IDLE_TIMEOUT`).
- [ ] **Step 2:** Rodar → FAIL.
- [ ] **Step 3: Implement `src/server.ts`** — `Bun.serve({ port, idleTimeout: 60, fetch, websocket })`; `setInterval(store.sweep, 60_000)`; serve `public/index.html`; `GET /mcp` → 405. Dockerfile: `FROM oven/bun:1-alpine`, copia `src public`, `CMD ["bun","src/server.ts"]`, `EXPOSE 8080`. compose: serviço `chat`, `ports: ["127.0.0.1:8080:8080"]`, `restart: unless-stopped`.
- [ ] **Step 4:** Rodar testes → PASS; `docker compose up -d --build` e `curl -s -X POST localhost:8080/mcp -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}'` → JSON com `serverInfo`.
- [ ] **Step 5:** `git commit -m "feat(server): http, websocket do painel e docker"`

### Task 4: Painel HTML + README

**Files:**
- Create: `public/index.html`, `README.md`

**Interfaces:**
- Consumes: protocolo WS da Task 3.

- [ ] **Step 1:** `public/index.html` (HTML+CSS+JS inline, sem libs): tela de entrada com nome do gestor (lembrado em `localStorage` com try/catch) e nome da sala; barra lateral com salas ativas e membros (clique entra); área de mensagens (sistema em cinza, agentes com cor por nome), toda renderização via `textContent`; mensagens com `actions` mostram botões que enviam o rótulo; barra de respostas rápidas fixas + campo de texto (Enter envia, Shift+Enter quebra linha); reconexão do WS com retry de 2 s.
- [ ] **Step 2:** Verificação manual: `docker compose up -d --build`, abrir `http://localhost:8080`, entrar em "dev", mandar mensagem via `curl` MCP com `acoes`, clicar no botão, conferir que o `chat_wait` do curl recebe; mensagem `<img src=x onerror=alert(1)>` aparece como texto.
- [ ] **Step 3:** `README.md`: subir com Docker; registrar no Claude Code (`claude mcp add --transport http chat http://localhost:8080/mcp`) e no Codex (`~/.codex/config.toml`: `[mcp_servers.chat]` `url = "http://localhost:8080/mcp"`); prompt sugerido para os agentes (entrar, loop `chat_wait`, responder, `chat_leave` ao fim).
- [ ] **Step 4:** `git commit -m "feat(painel): página do gestor com ações e respostas rápidas"`
