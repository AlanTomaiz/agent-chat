import type { ServerWebSocket } from "bun";

import { handleMcp } from "./mcp";
import { ChatError, RoomStore } from "./rooms";

export const SERVER_IDLE_TIMEOUT = 60;
const SWEEP_MS = 60_000;
const INDEX = new URL("../public/index.html", import.meta.url).pathname;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", ...(process.env.ALLOWED_HOSTS ?? "").split(",").filter(Boolean)]);

type Socket = ServerWebSocket<{ id: string; joining: boolean }>;

function hostname(value: string): string {
  try {
    return new URL(value.includes("://") ? value : `http://${value}`).hostname;
  } catch {
    return "";
  }
}

// Bloqueia sites de terceiros e DNS rebinding: Host local e Origin (se houver) da própria página.
function isTrusted(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  const origin = req.headers.get("origin");
  return LOCAL_HOSTS.has(hostname(host)) && (!origin || origin === `http://${host}` || origin === `https://${host}`);
}

async function serveMcp(req: Request, store: RoomStore): Promise<Response> {
  const sent = req.headers.get("mcp-session-id");
  if (req.method === "DELETE") {
    if (sent) store.leave(sent);
    return new Response(null, { status: 200 });
  }
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
  let body: any;
  try {
    body = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } }, { status: 400 });
  }
  const isInit = body?.method === "initialize";
  if (!sent && !isInit) {
    const error = { code: -32600, message: "Mcp-Session-Id ausente: chame initialize primeiro" };
    return Response.json({ jsonrpc: "2.0", id: body?.id ?? null, error }, { status: 400 });
  }
  const session = sent ?? crypto.randomUUID();
  const result = await handleMcp(body, session, store, req.signal);
  const headers = !sent ? { "mcp-session-id": session } : undefined;
  return result ? Response.json(result, { headers }) : new Response(null, { status: 202, headers });
}

function onPanelMessage(ws: Socket, raw: string | Buffer, store: RoomStore): void {
  try {
    const msg = JSON.parse(String(raw));
    if (msg.type === "join") {
      ws.data.joining = true;
      const messages = store.join(ws.data.id, msg.room, msg.name, "panel");
      ws.data.joining = false;
      ws.send(JSON.stringify({ type: "history", room: store.roomOf(ws.data.id), messages }));
    } else if (msg.type === "send") {
      store.send(ws.data.id, msg.text, msg.actions);
    } else if (msg.type === "leave") {
      store.leave(ws.data.id);
    }
  } catch (e) {
    ws.data.joining = false;
    const error = e instanceof ChatError ? e.message : "mensagem inválida";
    ws.send(JSON.stringify({ type: "error", error }));
  }
}

export function startServer(port: number, store = new RoomStore()) {
  const sockets = new Set<Socket>();
  store.onEvent((e) => {
    if (e.type === "rooms") {
      const payload = JSON.stringify({ type: "rooms", rooms: store.listRooms() });
      for (const ws of sockets) ws.send(payload);
      return;
    }
    const payload = JSON.stringify(e);
    for (const ws of sockets) {
      if (!ws.data.joining && store.roomOf(ws.data.id) === e.message.room) ws.send(payload);
    }
  });

  const server = Bun.serve({
    port,
    idleTimeout: SERVER_IDLE_TIMEOUT,
    async fetch(req, srv) {
      if (!isTrusted(req)) return new Response("Forbidden", { status: 403 });
      const { pathname } = new URL(req.url);
      if (pathname === "/mcp") return serveMcp(req, store);
      if (pathname === "/ws") {
        if (srv.upgrade(req, { data: { id: crypto.randomUUID(), joining: false } })) return undefined;
        return new Response("WebSocket esperado", { status: 400 });
      }
      if (pathname === "/" && req.method === "GET") return new Response(Bun.file(INDEX));
      return new Response("Not Found", { status: 404 });
    },
    websocket: {
      open(ws: Socket) {
        sockets.add(ws);
        ws.send(JSON.stringify({ type: "rooms", rooms: store.listRooms() }));
      },
      message: (ws: Socket, raw) => onPanelMessage(ws, raw, store),
      close(ws: Socket) {
        sockets.delete(ws);
        store.leave(ws.data.id);
      },
    },
  });

  return server;
}

if (import.meta.main) {
  const store = new RoomStore();
  const server = startServer(Number(process.env.PORT ?? 8080), store);
  setInterval(() => store.sweep(), SWEEP_MS);
  console.log(`agent-chat em http://localhost:${server.port}`);
}
