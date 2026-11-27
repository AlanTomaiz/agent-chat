import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { RoomStore } from "../src/rooms";
import { SERVER_IDLE_TIMEOUT, startServer } from "../src/server";

let store: RoomStore;
let server: ReturnType<typeof startServer>;
let base: string;

beforeEach(() => {
  store = new RoomStore();
  server = startServer(0, store);
  base = `http://localhost:${server.port}`;
});

afterEach(() => server.stop(true));

let seq = 0;
async function mcp(method: string, params?: unknown, session?: string, headers: Record<string, string> = {}) {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(session ? { "mcp-session-id": session } : {}), ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++seq, method, params }),
  });
}
const tool = async (session: string, name: string, args: object = {}) =>
  ((await (await mcp("tools/call", { name, arguments: args }, session)).json()) as any).result;

function panel() {
  const ws = new WebSocket(`ws://localhost:${server.port}/ws`);
  const inbox: any[] = [];
  const waiters: [(m: any) => boolean, (m: any) => void][] = [];
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data));
    inbox.push(msg);
    for (const w of [...waiters]) if (w[0](msg)) (waiters.splice(waiters.indexOf(w), 1), w[1](msg));
  };
  const next = (pred: (m: any) => boolean) =>
    new Promise<any>((resolve) => {
      const found = inbox.find(pred);
      found ? resolve(found) : waiters.push([pred, resolve]);
    });
  const opened = new Promise((r) => (ws.onopen = r));
  return { ws, next, opened, send: (m: object) => ws.send(JSON.stringify(m)) };
}

describe("http", () => {
  test("initialize sem sessão devolve Mcp-Session-Id", async () => {
    const r = await mcp("initialize", {});
    expect(r.headers.get("mcp-session-id")).toBeTruthy();
    expect(((await r.json()) as any).result.serverInfo.name).toBe("agent-chat");
  });

  test("requisição sem sessão (exceto initialize) responde 400 e não cria membro", async () => {
    const r = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "chat_join", arguments: { sala: "dev", nome: "x" } } }),
    });
    expect(r.status).toBe(400);
    expect(store.listRooms()).toEqual([]);
  });

  test("notificação responde 202", async () => {
    const r = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "mcp-session-id": "s1" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(r.status).toBe(202);
  });

  test("JSON inválido responde 400", async () => {
    const r = await fetch(`${base}/mcp`, { method: "POST", body: "{x" });
    expect(r.status).toBe(400);
  });

  test("sessão desconhecida pede chat_join", async () => {
    const result = await tool("desconhecida", "chat_send", { texto: "oi" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("use chat_join primeiro");
  });

  test("DELETE /mcp remove o membro", async () => {
    await tool("s1", "chat_join", { sala: "dev", nome: "claude" });
    await fetch(`${base}/mcp`, { method: "DELETE", headers: { "mcp-session-id": "s1" } });
    expect(store.listRooms()).toEqual([]);
  });

  test("GET / serve o painel", async () => {
    const r = await fetch(base);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
  });

  test("Origin de outro site é recusado", async () => {
    const r = await mcp("ping", {}, undefined, { origin: "http://evil.example" });
    expect(r.status).toBe(403);
  });

  test("Host que não é local é recusado (DNS rebinding)", async () => {
    const r = await mcp("ping", {}, undefined, { host: "evil.example:8080" });
    expect(r.status).toBe(403);
  });

  test("idleTimeout comporta o long-poll de 50 s", () => {
    expect(SERVER_IDLE_TIMEOUT).toBeGreaterThanOrEqual(60);
  });
});

describe("websocket do painel", () => {
  test("recebe lista de salas ao conectar", async () => {
    await tool("s1", "chat_join", { sala: "dev", nome: "claude" });
    const p = panel();
    const rooms = await p.next((m) => m.type === "rooms");
    expect(rooms.rooms[0].name).toBe("dev");
    p.ws.close();
  });

  test("painel e agente trocam mensagens na mesma sala", async () => {
    await tool("s1", "chat_join", { sala: "dev", nome: "claude" });
    const p = panel();
    await p.opened;
    p.send({ type: "join", room: "dev", name: "Quill" });
    await p.next((m) => m.type === "history");
    await tool("s1", "chat_wait", { timeout_s: 0 });

    await tool("s1", "chat_send", { texto: "olá gestor", acoes: ["Ok"] });
    const got = await p.next((m) => m.type === "message" && m.message.text === "olá gestor");
    expect(got.message.actions).toEqual(["Ok"]);

    p.send({ type: "send", text: "Prossiga" });
    const waited = await tool("s1", "chat_wait", { timeout_s: 2 });
    expect(waited.content[0].text).toContain("[Quill] Prossiga");
    p.ws.close();
  });

  test("painel não recebe mensagens de outra sala", async () => {
    await tool("s1", "chat_join", { sala: "outra", nome: "claude" });
    const p = panel();
    await p.opened;
    p.send({ type: "join", room: "dev", name: "Quill" });
    await p.next((m) => m.type === "history");
    await tool("s1", "chat_send", { texto: "segredo" });
    p.send({ type: "send", text: "marcador" });
    await p.next((m) => m.type === "message" && m.message.text === "marcador");
    const inboxHasSecret = await Promise.race([
      p.next((m) => m.type === "message" && m.message.text === "segredo").then(() => true),
      Bun.sleep(50).then(() => false),
    ]);
    expect(inboxHasSecret).toBe(false);
    p.ws.close();
  });

  test("erro de validação volta como {type:'error'}", async () => {
    const p = panel();
    await p.opened;
    p.send({ type: "join", room: "", name: "Quill" });
    expect((await p.next((m) => m.type === "error")).error).toContain("sala");
    p.ws.close();
  });

  test("fechar o painel remove a presença e apaga sala vazia", async () => {
    const p = panel();
    await p.opened;
    p.send({ type: "join", room: "dev", name: "Quill" });
    await p.next((m) => m.type === "history");
    p.ws.close();
    for (let i = 0; i < 20 && store.listRooms().length; i++) await Bun.sleep(10);
    expect(store.listRooms()).toEqual([]);
  });
});

describe("correções da revisão", () => {
  test("chat_wait abortado pelo cliente não consome a mensagem seguinte", async () => {
    await tool("a", "chat_join", { sala: "dev", nome: "A" });
    await tool("b", "chat_join", { sala: "dev", nome: "B" });
    await tool("a", "chat_wait", { timeout_s: 0 });
    const ctrl = new AbortController();
    const aborted = fetch(`${base}/mcp`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json", "mcp-session-id": "a" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/call", params: { name: "chat_wait", arguments: { timeout_s: 5 } } }),
    }).catch(() => "abortado");
    await Bun.sleep(50);
    ctrl.abort();
    expect(await aborted).toBe("abortado");
    await Bun.sleep(50);
    await tool("b", "chat_send", { texto: "mensagem importante" });
    const r = await tool("a", "chat_wait", { timeout_s: 1 });
    expect(r.content[0].text).toContain("[B] mensagem importante");
  });

  test("Origin em outra porta de localhost é recusado", async () => {
    const r = await mcp("ping", {}, "s1", { origin: "http://localhost:3000" });
    expect(r.status).toBe(403);
  });

  test("Origin da própria página é aceito", async () => {
    const r = await mcp("ping", {}, "s1", { origin: base });
    expect(r.status).toBe(200);
  });
});
