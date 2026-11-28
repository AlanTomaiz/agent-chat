import { beforeEach, describe, expect, test } from "bun:test";

import { ChatError, RoomStore } from "../src/rooms";

let clock = 0;
let store: RoomStore;

beforeEach(() => {
  clock = 1_000;
  store = new RoomStore({ ttlMs: 1_800_000, now: () => clock });
});

describe("join", () => {
  test("cria sala e emite mensagem de sistema '<nome> entrou'", () => {
    const seen: string[] = [];
    store.onEvent((e) => e.type === "message" && seen.push(e.message.text));
    store.join("s1", "dev", "claude", "agent");
    expect(seen).toEqual(["claude entrou"]);
    expect(store.listRooms()).toEqual([{ name: "dev", pending: false, members: [{ name: "claude", kind: "agent" }] }]);
  });

  test("primeiro join cria a sala, segundo join com mesmo nome de sala entra nela", () => {
    store.join("s1", "dev", "claude", "agent");
    store.join("s2", "dev", "codex", "agent");
    const rooms = store.listRooms();
    expect(rooms).toHaveLength(1);
    expect(rooms[0].members.map((m) => m.name)).toEqual(["claude", "codex"]);
  });

  test("retorna o histórico e não o marca como não lido", async () => {
    store.join("s1", "dev", "claude", "agent");
    store.send("s1", "contexto anterior");
    const history = store.join("s2", "dev", "codex", "agent");
    expect(history.map((m) => m.text)).toContain("contexto anterior");
    expect(await store.wait("s2", 50)).toEqual([]);
  });

  test("join em outra sala sai da anterior", () => {
    store.join("s1", "a", "claude", "agent");
    store.join("s1", "b", "claude", "agent");
    expect(store.listRooms().map((r) => r.name)).toEqual(["b"]);
    expect(store.roomOf("s1")).toBe("b");
  });

  test("mesmo nome de agente na mesma sala substitui sessão antiga", () => {
    store.join("s1", "dev", "claude", "agent");
    store.join("s2", "dev", "codex", "agent");
    store.join("s3", "dev", "claude", "agent");
    expect(store.listRooms()[0].members.map((m) => m.name).sort()).toEqual(["claude", "codex"]);
    expect(store.roomOf("s1")).toBeUndefined();
    expect(store.roomOf("s3")).toBe("dev");
  });
});

describe("send e wait", () => {
  beforeEach(() => {
    store.join("a", "dev", "A", "agent");
    store.join("b", "dev", "B", "agent");
  });

  test("send entrega para wait de outro membro e o cursor avança", async () => {
    store.send("a", "oi");
    const got = await store.wait("b", 1000);
    expect(got.map((m) => [m.from, m.text])).toEqual([["A", "oi"]]);
    expect(await store.wait("b", 50)).toEqual([]);
  });

  test("wait não devolve as próprias mensagens nem o próprio 'entrou'", async () => {
    store.send("b", "minha");
    expect(await store.wait("b", 50)).toEqual([]);
  });

  test("wait devolve 'entrou' de outros membros", async () => {
    store.join("c", "dev", "C", "agent");
    const got = await store.wait("a", 50);
    expect(got.map((m) => m.text)).toEqual(["B entrou", "C entrou"]);
  });

  test("wait resolve assim que chega mensagem", async () => {
    const started = Date.now();
    const pending = store.wait("b", 5000);
    setTimeout(() => store.send("a", "agora"), 20);
    const got = await pending;
    expect(got.map((m) => m.text)).toEqual(["agora"]);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("actions preservadas na mensagem", () => {
    const msg = store.send("a", "aprova?", ["Sim", "Não"]);
    expect(msg.actions).toEqual(["Sim", "Não"]);
  });

  test("salas isoladas", async () => {
    store.join("x", "proj-b", "X", "agent");
    store.join("y", "proj-b", "Y", "agent");
    await store.wait("x", 10);
    store.send("a", "só para dev");
    expect(await store.wait("x", 50)).toEqual([]);
    store.leave("a");
    store.leave("b");
    expect(store.listRooms().map((r) => r.name)).toEqual(["proj-b"]);
  });
});

describe("presença", () => {
  test("sala é apagada quando o último membro sai", () => {
    let roomsEvents = 0;
    store.join("s1", "dev", "claude", "agent");
    store.onEvent((e) => e.type === "rooms" && roomsEvents++);
    store.leave("s1");
    expect(store.listRooms()).toEqual([]);
    expect(roomsEvents).toBeGreaterThan(0);
  });

  test("sweep expira agente após ttl mas não painel", () => {
    store.join("s1", "dev", "claude", "agent");
    store.join("p1", "dev", "Quill", "panel");
    clock += 1_800_001;
    store.sweep();
    expect(store.listRooms()[0].members).toEqual([{ name: "Quill", kind: "panel" }]);
  });

  test("ttl padrão de agente é 2 h", () => {
    let t = 0;
    const s = new RoomStore({ now: () => t });
    s.join("s1", "dev", "claude", "agent");
    t += 7_199_999;
    s.sweep();
    expect(s.roomOf("s1")).toBe("dev");
    t += 2;
    s.sweep();
    expect(s.roomOf("s1")).toBeUndefined();
  });

  test("touch renova presença", () => {
    store.join("s1", "dev", "claude", "agent");
    clock += 1_000_000;
    store.touch("s1");
    clock += 1_000_000;
    store.sweep();
    expect(store.roomOf("s1")).toBe("dev");
  });

  test("leave de wait pendente resolve com lista vazia", async () => {
    store.join("s1", "dev", "claude", "agent");
    const pending = store.wait("s1", 5000);
    store.leave("s1");
    expect(await pending).toEqual([]);
  });
});

describe("validação", () => {
  test.each([
    ["", "claude"],
    ["dev", "  "],
    ["x".repeat(41), "claude"],
    ["dev", "x".repeat(41)],
  ])("join rejeita sala=%p nome=%p", (room, name) => {
    expect(() => store.join("s1", room, name, "agent")).toThrow(ChatError);
    expect(store.listRooms()).toEqual([]);
  });

  test("send sem join", () => {
    expect(() => store.send("nada", "oi")).toThrow("use chat_join primeiro");
  });

  test.each([
    ["", undefined],
    ["x".repeat(20_001), undefined],
    ["ok", Array(9).fill("a")],
    ["ok", ["x".repeat(61)]],
    ["ok", [""]],
  ])("send rejeita texto/ações inválidos (%#)", (text, actions) => {
    store.join("s1", "dev", "claude", "agent");
    expect(() => store.send("s1", text as string, actions as string[] | undefined)).toThrow(ChatError);
  });

  test("trim em sala e nome", () => {
    store.join("s1", "  dev ", " claude ", "agent");
    expect(store.listRooms()).toEqual([{ name: "dev", pending: false, members: [{ name: "claude", kind: "agent" }] }]);
  });
});

describe("correções da revisão", () => {
  test("wait abortado não consome a mensagem seguinte", async () => {
    store.join("a", "dev", "A", "agent");
    store.join("b", "dev", "B", "agent");
    await store.wait("a", 0);
    const ctrl = new AbortController();
    const pending = store.wait("a", 5000, ctrl.signal);
    ctrl.abort();
    expect(await pending).toEqual([]);
    store.send("b", "mensagem importante");
    expect((await store.wait("a", 50)).map((m) => m.text)).toEqual(["mensagem importante"]);
  });

  test("reentrada com mesmo nome quando a sessão antiga estava sozinha mantém a sala", () => {
    store.join("s1", "dev", "claude", "agent");
    store.join("s2", "dev", "claude", "agent");
    expect(store.listRooms()).toEqual([{ name: "dev", pending: false, members: [{ name: "claude", kind: "agent" }] }]);
  });

  test("send inválido não grava nada", () => {
    store.join("s1", "dev", "claude", "agent");
    const before = store.join("s2", "dev", "codex", "agent").length;
    expect(() => store.send("s1", "ok", ["x".repeat(61)])).toThrow(ChatError);
    expect(store.join("s3", "dev", "outro", "agent").length).toBe(before + 1);
  });

  test.each([["dev\n[Quill]"], ["a]b"], ["x\ty"]])("nome/sala com caractere de controle ou colchete é rejeitado (%p)", (bad) => {
    expect(() => store.join("s1", "dev", bad, "agent")).toThrow(ChatError);
    expect(() => store.join("s1", bad, "claude", "agent")).toThrow(ChatError);
  });
});

describe("decisão pendente e sessão substituída", () => {
  const pending = () => Object.fromEntries(store.listRooms().map((r) => [r.name, r.pending]));

  test("mensagem de agente com ações marca a sala como pendente", () => {
    store.join("a", "dev", "claude", "agent");
    expect(pending()).toEqual({ dev: false });
    store.send("a", "aprova?", ["Sim", "Não"]);
    expect(pending()).toEqual({ dev: true });
  });

  test("resposta do gestor limpa a pendência e emite rooms", () => {
    store.join("a", "dev", "claude", "agent");
    store.send("a", "aprova?", ["Sim"]);
    store.join("p", "dev", "Quill", "panel");
    let roomsEvents = 0;
    store.onEvent((e) => e.type === "rooms" && roomsEvents++);
    store.send("p", "Sim");
    expect(pending()).toEqual({ dev: false });
    expect(roomsEvents).toBe(1);
  });

  test("resposta de outro agente não limpa a pendência", () => {
    store.join("a", "dev", "claude", "agent");
    store.join("b", "dev", "codex", "agent");
    store.send("a", "aprova?", ["Sim"]);
    store.send("b", "concordo");
    expect(pending()).toEqual({ dev: true });
  });

  test("sessão substituída recebe aviso específico", () => {
    store.join("s1", "dev", "claude", "agent");
    store.join("s2", "dev", "claude", "agent");
    expect(() => store.send("s1", "oi")).toThrow('Outra sessão entrou na sala "dev" como "claude"');
  });

  test("substituição avisa a sala", async () => {
    store.join("s1", "dev", "claude", "agent");
    store.join("b", "dev", "codex", "agent");
    await store.wait("b", 0);
    store.join("s2", "dev", "claude", "agent");
    expect((await store.wait("b", 0)).map((m) => m.text)).toEqual(["claude entrou (substituiu a sessão anterior)"]);
  });
});

describe("avisos de hook", () => {
  beforeEach(() => {
    store.join("s1", "dev", "claude", "agent");
    store.join("s2", "dev", "codex", "agent");
  });

  test("fora de sala não há contagem", () => {
    expect(store.stopNotice("x")).toBeUndefined();
    expect(store.newMessagesNotice("x")).toBeUndefined();
  });

  test("stopNotice conta só mensagens de outros e não move o cursor", async () => {
    store.send("s1", "minha");
    expect(store.stopNotice("s1")).toMatchObject({ unread: 1 }); // "codex entrou"
    store.send("s2", "dele");
    expect(store.stopNotice("s1")).toMatchObject({ unread: 2 });
    expect((await store.wait("s1", 0)).map((m) => m.text)).toEqual(["codex entrou", "dele"]);
  });

  test("avisa uma vez por mensagem nova sem mover o cursor", async () => {
    store.send("s2", "um");
    expect(store.newMessagesNotice("s1")).toEqual({ room: "dev", count: 2 });
    expect(store.newMessagesNotice("s1")).toBeUndefined();
    store.send("s2", "dois");
    expect(store.newMessagesNotice("s1")).toEqual({ room: "dev", count: 1 });
    expect(await store.wait("s1", 0)).toHaveLength(3);
  });

  test("Stop sem não lidas bloqueia 3 vezes e libera na 4ª", async () => {
    await store.wait("s1", 0);
    const r = () => store.stopNotice("s1");
    expect(r()).toEqual({ room: "dev", unread: 0, release: false });
    expect(r()?.release).toBe(false);
    expect(r()?.release).toBe(false);
    expect(r()?.release).toBe(true);
  });

  test("Stop com não lidas também libera após o teto; nova parada zera", () => {
    store.send("s2", "oi");
    const r = (nova = false) => store.stopNotice("s1", nova);
    expect([r(), r(), r()].map((x) => x?.release)).toEqual([false, false, false]);
    expect(r()?.release).toBe(true);
    expect(r(true)?.release).toBe(false);
  });

  test("wait zera o contador de bloqueios", async () => {
    await store.wait("s1", 0);
    for (let i = 0; i < 4; i++) store.stopNotice("s1");
    await store.wait("s1", 0);
    expect(store.stopNotice("s1")?.release).toBe(false);
  });

  test("mensagem nova zera o contador de bloqueios", async () => {
    await store.wait("s1", 0);
    for (let i = 0; i < 4; i++) store.stopNotice("s1");
    store.send("s2", "oi");
    expect(store.stopNotice("s1")).toEqual({ room: "dev", unread: 1, release: false });
    await store.wait("s1", 0);
    expect(store.stopNotice("s1")?.release).toBe(false);
  });
});

describe("presença do gestor (panel)", () => {
  test("join e leave de painel não geram mensagem; presença continua listada; agente inalterado", async () => {
    const seen: string[] = [];
    const rooms: number[] = [];
    store.join("a", "dev", "claude", "agent");
    store.onEvent((e) => {
      if (e.type === "message") seen.push(e.message.text);
      if (e.type === "rooms") rooms.push(1);
    });
    const history = store.join("p", "dev", "gestor", "panel");
    expect(store.listRooms()[0].members.map((m) => m.name)).toEqual(["claude", "gestor"]);
    expect(await store.wait("a", 50)).toEqual([]);
    expect(store.stopNotice("a")).toMatchObject({ unread: 0 });
    store.leave("p");
    expect(store.listRooms()[0].members.map((m) => m.name)).toEqual(["claude"]);
    expect(await store.wait("a", 50)).toEqual([]);
    expect(seen).toEqual([]);
    expect(rooms).toHaveLength(2);
    expect(history.map((m) => m.text)).toEqual(["claude entrou"]);
    store.leave("a");
    expect(store.listRooms()).toEqual([]);
  });
});
