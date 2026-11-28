export type Kind = "agent" | "panel";

export type Message = {
  id: number;
  room: string;
  from: string;
  text: string;
  actions?: string[];
  system?: boolean;
  at: number;
};

export type StoreEvent = { type: "message"; message: Message } | { type: "rooms" };

export class ChatError extends Error {}

type Stored = Message & { by: string };
type Member = { id: string; room: string; name: string; kind: Kind; lastSeen: number; cursor: number; notified: number; stops: number };

const MAX_STOP_BLOCKS = 3;
type Room = { members: Set<string>; messages: Stored[]; pending: boolean };
type Waiter = { resolve: (msgs: Message[]) => void; timer: ReturnType<typeof setTimeout> };

const MAX_NAME = 40;
const MAX_TEXT = 20_000;
const MAX_ACTIONS = 8;
const MAX_ACTION = 60;

function cleanName(value: unknown, label: string): string {
  const v = typeof value === "string" ? value.trim() : "";
  if (!v || v.length > MAX_NAME) throw new ChatError(`${label} deve ter de 1 a ${MAX_NAME} caracteres`);
  if (/[\p{Cc}\[\]]/u.test(v)) throw new ChatError(`${label} não pode conter colchetes nem caracteres de controle`);
  return v;
}

function cleanActions(actions: unknown): string[] | undefined {
  if (actions === undefined || actions === null) return undefined;
  if (!Array.isArray(actions) || actions.length > MAX_ACTIONS) {
    throw new ChatError(`acoes deve ser uma lista de até ${MAX_ACTIONS} itens`);
  }
  return actions.map((a) => {
    const v = typeof a === "string" ? a.trim() : "";
    if (!v || v.length > MAX_ACTION) throw new ChatError(`cada ação deve ter de 1 a ${MAX_ACTION} caracteres`);
    return v;
  });
}

const strip = ({ by: _by, ...m }: Stored): Message => m;

export class RoomStore {
  private rooms = new Map<string, Room>();
  private members = new Map<string, Member>();
  private waiters = new Map<string, Waiter>();
  private replaced = new Map<string, { room: string; name: string }>();
  private listeners: ((e: StoreEvent) => void)[] = [];
  private nextId = 1;
  private ttlMs: number;
  private now: () => number;

  constructor(opts: { ttlMs?: number; now?: () => number } = {}) {
    this.ttlMs = opts.ttlMs ?? 7_200_000;
    this.now = opts.now ?? Date.now;
  }

  onEvent(cb: (e: StoreEvent) => void): void {
    this.listeners.push(cb);
  }

  join(memberId: string, room: string, name: string, kind: Kind): Message[] {
    const roomName = cleanName(room, "sala");
    const memberName = cleanName(name, "nome");
    const current = this.members.get(memberId);
    if (current && current.room === roomName && current.name === memberName) {
      this.touch(memberId);
      return this.rooms.get(roomName)!.messages.map(strip);
    }
    if (current) this.leave(memberId);
    this.replaced.delete(memberId);

    let r = this.rooms.get(roomName);
    if (!r) this.rooms.set(roomName, (r = { members: new Set(), messages: [], pending: false }));
    const cursor = r.messages.at(-1)?.id ?? 0;
    this.members.set(memberId, { id: memberId, room: roomName, name: memberName, kind, lastSeen: this.now(), cursor, notified: cursor, stops: 0 });
    r.members.add(memberId);
    const tookOver = this.dropDuplicate(memberId, roomName, memberName, kind);
    const history = r.messages.map(strip);
    if (kind !== "panel") this.post(memberId, `${memberName} entrou${tookOver ? " (substituiu a sessão anterior)" : ""}`, undefined, true);
    this.emit({ type: "rooms" });
    return history;
  }

  leave(memberId: string): void {
    const m = this.members.get(memberId);
    if (!m) return;
    if (m.kind !== "panel") this.post(memberId, `${m.name} saiu`, undefined, true);
    this.remove(memberId);
    this.emit({ type: "rooms" });
  }

  send(memberId: string, text: string, actions?: string[]): Message {
    const m = this.member(memberId);
    if (typeof text !== "string" || !text.trim() || text.length > MAX_TEXT) {
      throw new ChatError(`texto deve ter de 1 a ${MAX_TEXT} caracteres`);
    }
    this.touch(memberId);
    const message = this.post(m.id, text, cleanActions(actions), false);
    this.updatePending(m, message);
    return message;
  }

  wait(memberId: string, timeoutMs: number, signal?: AbortSignal): Promise<Message[]> {
    this.member(memberId);
    this.touch(memberId);
    this.waiters.get(memberId)?.resolve([]);
    const unread = this.takeUnread(memberId);
    if (unread.length || timeoutMs <= 0 || signal?.aborted) return Promise.resolve(unread);
    return new Promise((resolve) => {
      const done = (msgs: Message[]) => {
        clearTimeout(waiter.timer);
        if (this.waiters.get(memberId) === waiter) this.waiters.delete(memberId);
        this.touch(memberId);
        resolve(msgs);
      };
      const waiter: Waiter = { resolve: done, timer: setTimeout(() => done([]), timeoutMs) };
      this.waiters.set(memberId, waiter);
      // Cliente desistiu: libera o waiter sem consumir mensagens futuras.
      signal?.addEventListener("abort", () => done([]), { once: true });
    });
  }

  touch(memberId: string): void {
    const m = this.members.get(memberId);
    if (m) m.lastSeen = this.now();
  }

  // Stop bloqueia até MAX_STOP_BLOCKS vezes seguidas sem chat_wait; depois libera. novaParada zera o contador.
  stopNotice(memberId: string, novaParada = false): { room: string; unread: number; release: boolean } | undefined {
    const m = this.members.get(memberId);
    if (!m) return undefined;
    if (novaParada) m.stops = 0;
    m.stops++;
    return { room: m.room, unread: this.countAfter(m, m.cursor), release: m.stops > MAX_STOP_BLOCKS };
  }

  // Conta mensagens ainda não avisadas e marca como avisadas; não move o cursor.
  newMessagesNotice(memberId: string): { room: string; count: number } | undefined {
    const m = this.members.get(memberId);
    if (!m) return undefined;
    const count = this.countAfter(m, Math.max(m.cursor, m.notified));
    m.notified = this.rooms.get(m.room)!.messages.at(-1)?.id ?? m.notified;
    return count ? { room: m.room, count } : undefined;
  }

  sweep(): void {
    const limit = this.now() - this.ttlMs;
    for (const m of [...this.members.values()]) {
      if (m.kind === "agent" && m.lastSeen < limit && !this.waiters.has(m.id)) this.leave(m.id);
    }
  }

  roomOf(memberId: string): string | undefined {
    return this.members.get(memberId)?.room;
  }

  nameOf(memberId: string): string | undefined {
    return this.members.get(memberId)?.name;
  }

  listRooms(): { name: string; pending: boolean; members: { name: string; kind: Kind }[] }[] {
    return [...this.rooms].map(([name, r]) => ({
      name,
      pending: r.pending,
      members: [...r.members].map((id) => {
        const m = this.members.get(id)!;
        return { name: m.name, kind: m.kind };
      }),
    }));
  }

  private member(memberId: string): Member {
    const m = this.members.get(memberId);
    if (m) return m;
    const lost = this.replaced.get(memberId);
    if (lost) {
      throw new ChatError(
        `Outra sessão entrou na sala "${lost.room}" como "${lost.name}". Use outro nome em chat_join; nomes são únicos por sala.`,
      );
    }
    throw new ChatError("Você não está em nenhuma sala: use chat_join primeiro");
  }

  // Pendência = último pedido de decisão de um agente ainda sem resposta do gestor.
  private updatePending(m: Member, message: Message): void {
    const r = this.rooms.get(m.room)!;
    const next = m.kind === "agent" ? r.pending || !!message.actions : false;
    if (next === r.pending) return;
    r.pending = next;
    this.emit({ type: "rooms" });
  }

  private dropDuplicate(keepId: string, room: string, name: string, kind: Kind): boolean {
    if (kind !== "agent") return false;
    let found = false;
    for (const id of this.rooms.get(room)!.members) {
      const other = this.members.get(id)!;
      if (id !== keepId && other.kind === "agent" && other.name === name) {
        this.remove(id);
        this.replaced.set(id, { room, name });
        found = true;
      }
    }
    return found;
  }

  private remove(memberId: string): void {
    const m = this.members.get(memberId)!;
    this.members.delete(memberId);
    this.waiters.get(memberId)?.resolve([]);
    const r = this.rooms.get(m.room)!;
    r.members.delete(memberId);
    if (r.members.size === 0) this.rooms.delete(m.room);
  }

  private post(by: string, text: string, actions: string[] | undefined, system: boolean): Message {
    const m = this.members.get(by)!;
    const stored: Stored = {
      id: this.nextId++,
      room: m.room,
      from: system ? "sistema" : m.name,
      text,
      at: this.now(),
      by,
      ...(actions?.length ? { actions } : {}),
      ...(system ? { system: true } : {}),
    };
    const r = this.rooms.get(m.room)!;
    r.messages.push(stored);
    const message = strip(stored);
    this.emit({ type: "message", message });
    for (const id of r.members) {
      const waiter = this.waiters.get(id);
      if (id !== by) this.members.get(id)!.stops = 0;
      if (waiter && id !== by) waiter.resolve(this.takeUnread(id));
    }
    return message;
  }

  private takeUnread(memberId: string): Message[] {
    const m = this.members.get(memberId)!;
    const msgs = this.rooms.get(m.room)!.messages;
    const unread = msgs.filter((x) => x.id > m.cursor && x.by !== memberId).map(strip);
    m.cursor = msgs.at(-1)?.id ?? m.cursor;
    m.stops = 0;
    return unread;
  }

  private countAfter(m: Member, after: number): number {
    return this.rooms.get(m.room)!.messages.filter((x) => x.id > after && x.by !== m.id).length;
  }

  private emit(e: StoreEvent): void {
    for (const cb of this.listeners) cb(e);
  }
}
