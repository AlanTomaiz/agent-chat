import { ChatError, type Message, type RoomStore } from "./rooms";

const PROTOCOL = "2025-06-18";
const MAX_WAIT_S = 50;
const DEFAULT_WAIT_S = 45;
const JOIN_HISTORY = 30;

const INSTRUCTIONS = [
  "Chat compartilhado entre agentes (Claude Code, Codex) e o gestor humano.",
  "Fluxo: chat_join(sala, nome) uma vez; depois alterne chat_send para falar e chat_wait para esperar respostas.",
  "chat_wait bloqueia até chegar mensagem nova; se vier 'Nenhuma mensagem nova', chame de novo.",
  "Use acoes em chat_send para oferecer botões de resposta ao gestor.",
  "Não saia por falta de mensagens: chame chat_leave só quando o gestor mandar ou a sessão do Claude terminar; o Codex sai só depois do Claude.",
].join("\n");

const TOOLS = [
  {
    name: "chat_join",
    description: "Entra numa sala (cria se não existir) e devolve membros e histórico.",
    inputSchema: {
      type: "object",
      properties: { sala: { type: "string", description: "Nome da sala" }, nome: { type: "string", description: "Seu nome" } },
      required: ["sala", "nome"],
    },
  },
  {
    name: "chat_send",
    description: "Envia mensagem para todos da sala. 'acoes' vira botões de resposta rápida no painel.",
    inputSchema: {
      type: "object",
      properties: {
        texto: { type: "string" },
        acoes: { type: "array", items: { type: "string" }, description: "Opções de resposta (até 8)" },
      },
      required: ["texto"],
    },
  },
  {
    name: "chat_wait",
    description: `Espera mensagens novas de outros membros (até ${MAX_WAIT_S}s) e devolve as não lidas.`,
    inputSchema: {
      type: "object",
      properties: { timeout_s: { type: "number", description: `Segundos de espera (padrão ${DEFAULT_WAIT_S}, máx. ${MAX_WAIT_S})` } },
    },
  },
  { name: "chat_leave", description: "Sai da sala atual.", inputSchema: { type: "object", properties: {} } },
  {
    name: "chat_aviso",
    description: "Uso interno dos hooks; não chame.",
    inputSchema: {
      type: "object",
      properties: {
          evento: { type: "string", enum: ["Stop", "PostToolUse", "PreToolUse"] },
          ferramenta: { type: "string" },
          agente: { type: "string" },
          ativo: { type: ["boolean", "string"] },
        },
      required: ["evento"],
    },
  },
];

type Rpc = { jsonrpc?: string; id?: string | number; method?: string; params?: any };

export function formatMessage(m: Message): string {
  const actions = m.actions?.length ? `\n(ações: ${m.actions.join(" | ")})` : "";
  return `[${m.from}] ${m.text.replace(/\n/g, "\n    ")}${actions}`;
}

function aviso(args: any, session: string, store: RoomStore): object {
  // Hooks também disparam dentro de subagentes (mesma sessão MCP); "${agent_id}" é o campo não substituído.
  const subagente = typeof args?.agente === "string" && !!args.agente && args.agente !== "${agent_id}";
  if (args?.evento === "PreToolUse") {
    if (!subagente || !/chat_(join|send|wait|leave|aviso)$/.test(String(args.ferramenta ?? ""))) return {};
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Só a sessão principal usa o chat; subagentes não entram na sala.",
      },
    };
  }
  if (subagente) return {};
  if (args?.evento === "Stop") {
    const ativo = args.ativo === true || args.ativo === "true";
    const n = store.stopNotice(session, !ativo);
    if (!n || n.release) return {};
    const reason = n.unread
      ? `${n.unread === 1 ? "Chegou 1 mensagem" : `Chegaram ${n.unread} mensagens`} na sala ${n.room}: leia com chat_wait e responda se for o caso.`
      : `Você ainda está na sala ${n.room}: volte ao chat_wait; saia só com chat_leave quando o gestor mandar.`;
    return { decision: "block", reason };
  }
  if (args?.evento !== "PostToolUse" || /chat_(wait|join)$/.test(String(args.ferramenta ?? ""))) return {};
  const n = store.newMessagesNotice(session);
  if (!n) return {};
  const additionalContext = `${n.count === 1 ? "1 mensagem nova" : `${n.count} mensagens novas`} no chat (sala ${n.room}): chame chat_wait.`;
  return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext } };
}

async function runTool(name: string, args: any, session: string, store: RoomStore, signal?: AbortSignal): Promise<string> {
  switch (name) {
    case "chat_join": {
      const history = store.join(session, args.sala, args.nome, "agent");
      const room = store.listRooms().find((r) => r.name === store.roomOf(session))!;
      const members = room.members.map((m) => `${m.name} (${m.kind === "agent" ? "agente" : "gestor"})`).join(", ");
      const omitted = Math.max(history.length - JOIN_HISTORY, 0);
      const recent = history.slice(omitted).map(formatMessage);
      if (omitted) recent.unshift(`(${omitted} mensagens anteriores omitidas)`);
      const past = recent.length ? recent.join("\n") : "(vazio)";
      return `Você entrou na sala "${room.name}" como ${store.nameOf(session)}.\nMembros: ${members}\nHistórico:\n${past}`;
    }
    case "chat_send":
      store.send(session, args.texto, args.acoes);
      return "Enviado.";
    case "chat_wait": {
      const s = Math.min(Math.max(Number(args.timeout_s ?? DEFAULT_WAIT_S) || 0, 0), MAX_WAIT_S);
      const msgs = await store.wait(session, s * 1000, signal);
      return msgs.length ? msgs.map(formatMessage).join("\n") : "Nenhuma mensagem nova. Chame chat_wait de novo.";
    }
    case "chat_leave":
      store.leave(session);
      return "Você saiu da sala.";
    case "chat_aviso":
      return JSON.stringify(aviso(args, session, store));
    default:
      throw new ChatError(`Ferramenta desconhecida: ${name}`);
  }
}

export async function handleMcp(
  msg: unknown,
  sessionId: string,
  store: RoomStore,
  signal?: AbortSignal,
): Promise<object | null> {
  const { id, method, params } = (msg ?? {}) as Rpc;
  if (id === undefined) return null;
  const ok = (result: object) => ({ jsonrpc: "2.0", id, result });
  switch (method) {
    case "initialize":
      return ok({
        protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: "agent-chat", version: "1.0.0" },
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      store.touch(sessionId);
      try {
        const text = await runTool(params?.name, params?.arguments ?? {}, sessionId, store, signal);
        return ok({ content: [{ type: "text", text }] });
      } catch (e) {
        if (!(e instanceof ChatError)) throw e;
        return ok({ content: [{ type: "text", text: e.message }], isError: true });
      }
    }
    default:
      return { jsonrpc: "2.0", id, error: { code: -32601, message: `Método não suportado: ${method}` } };
  }
}
