const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { dirname, resolve } = require("node:path");
const test = require("node:test");
const { runInThisContext } = require("node:vm");
const ts = require("typescript");

function loadTurnProcess() {
  const cache = new Map();
  function load(relative) {
    const filename = resolve(__dirname, "..", relative);
    if (cache.has(filename)) return cache.get(filename).exports;
    const mod = { exports: {} };
    cache.set(filename, mod);
    const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2020,
        jsx: ts.JsxEmit.ReactJSX,
      },
    }).outputText;
    const realRequire = createRequire(filename);
    const localRequire = (id) => {
      if (id === "react-native") {
        return {
          Platform: { OS: "web" },
          StyleSheet: { create: (styles) => styles },
          View: "View",
          Text: "Text",
          Pressable: "Pressable",
        };
      }
      if (id === "@getpaseo/plugin/client") {
        return { usePaseo: () => null };
      }
      if (
        id === "./checklist-live" ||
        id === "./glyph" ||
        id === "./motion" ||
        id === "./pulse-dot" ||
        id === "./reasoning-trace" ||
        id === "./selection" ||
        id === "./task-list" ||
        id === "./tool-callouts"
      ) {
        return new Proxy({}, { get: (_, key) => (key === "unselectable" ? {} : () => null) });
      }
      if (id.startsWith(".")) {
        const base = resolve(dirname(filename), id);
        return load(base + (base.endsWith(".ts") || base.endsWith(".tsx") ? "" : ".ts"));
      }
      return realRequire(id);
    };
    runInThisContext(`(function(require,module,exports){${compiled}\n})`, { filename })(
      localRequire,
      mod,
      mod.exports,
    );
    return mod.exports;
  }
  return load("client/components/turn-process.tsx");
}

test("computeTurnProcessSnapshot partitions by user_message, includes failed calls, excludes ask, and keeps latest todo", () => {
  const { computeTurnProcessSnapshot, matchTurnForUserMessage, formatTurnProcessSummary } =
    loadTurnProcess();

  const snapshot = computeTurnProcessSnapshot([
    {
      kind: "user_message",
      id: "u1",
      at: 1000,
      seq: 1,
      order: 1,
      messageId: "msg-1",
      text: "Check files",
    },
    {
      kind: "reasoning",
      id: "r1",
      at: 1100,
      seq: 2,
      order: 2,
      text: "Let me inspect the repo",
    },
    {
      kind: "tool_call",
      id: "t1",
      at: 1200,
      seq: 3,
      order: 3,
      payload: { name: "read", status: "completed", detail: { path: "a.ts" } },
    },
    {
      kind: "tool_call",
      id: "t2",
      at: 1300,
      seq: 4,
      order: 4,
      payload: { name: "bash", status: "failed", error: "exit 1" },
    },
    {
      kind: "tool_call",
      id: "t3",
      at: 1400,
      seq: 5,
      order: 5,
      payload: { name: "ask_question", status: "running" },
    },
    {
      kind: "todo",
      id: "todo1",
      at: 1500,
      seq: 6,
      order: 6,
      todoItems: [{ text: "old", done: false }],
    },
    {
      kind: "todo",
      id: "todo2",
      at: 1600,
      seq: 7,
      order: 7,
      todoItems: [{ text: "new", done: true }],
    },
    {
      kind: "assistant_message",
      id: "a1",
      at: 1700,
      seq: 8,
      order: 8,
      text: "All done.",
    },
    {
      kind: "user_message",
      id: "u2",
      at: 2000,
      seq: 9,
      order: 9,
      clientMessageId: "client-2",
      text: "Now edit",
    },
    {
      kind: "tool_call",
      id: "t4",
      at: 2100,
      seq: 10,
      order: 10,
      payload: { name: "edit", status: "running", detail: { path: "b.ts" } },
    },
  ]);

  assert.equal(snapshot.turns.length, 2);
  assert.equal(snapshot.latestTurnIndex, 2);

  const turn1 = matchTurnForUserMessage(snapshot, {
    messageId: "msg-1",
    text: "Check files",
    timestampMs: 1000,
  });
  assert.ok(turn1);
  assert.equal(turn1.hasAssistantReply, true);
  assert.equal(turn1.hasRunningTool, false);
  // Reasoning + read + failed bash + latest todo (only ask_question stays outside)
  assert.equal(turn1.items.length, 4);
  assert.equal(turn1.items[3].kind, "todo");
  assert.equal(turn1.items[3].items[0].text, "new");
  assert.equal(formatTurnProcessSummary(turn1, false), "读取了 1 个文件、执行了 1 条命令、1 段思考");

  const turn2 = matchTurnForUserMessage(snapshot, {
    clientMessageId: "client-2",
    text: "Now edit",
    timestampMs: 2050,
  });
  assert.ok(turn2);
  assert.equal(turn2.hasRunningTool, true);
  assert.equal(turn2.hasAssistantReply, false);
  assert.equal(formatTurnProcessSummary(turn2, true), "正在处理 · 修改了 1 个文件");
});

test("matchTurnForUserMessage falls back to text + timestamp and formats reasoning-only turns", () => {
  const { computeTurnProcessSnapshot, matchTurnForUserMessage, formatTurnProcessSummary } =
    loadTurnProcess();

  const snapshot = computeTurnProcessSnapshot([
    { kind: "user_message", id: "u1", at: 10_000, order: 1, text: "Explain this" },
    { kind: "reasoning", id: "r1", at: 10_200, order: 2, text: "Thinking part 1" },
    { kind: "reasoning", id: "r2", at: 10_400, order: 3, text: "Thinking part 1 and more" },
  ]);

  const turn = matchTurnForUserMessage(snapshot, {
    text: "Explain this",
    timestampMs: 10_500,
  });
  assert.ok(turn);
  // Prefix streaming reasoning collapses into one entry
  assert.equal(turn.items.length, 1);
  assert.equal(formatTurnProcessSummary(turn, true), "正在思考…");
  assert.equal(formatTurnProcessSummary(turn, false), "思考过程");
});

test("computeTurnProcessSnapshot groups consecutive pure-image assistant messages across hidden tools", () => {
  const { computeTurnProcessSnapshot, matchAssistantImageBatch, extractPureImageMessage } =
    loadTurnProcess();

  assert.deepEqual(extractPureImageMessage("![Image](file:///tmp/a.jpg)"), [
    { src: "file:///tmp/a.jpg", alt: "Image" },
  ]);
  assert.equal(extractPureImageMessage("看这张图 ![Image](file:///tmp/a.jpg)"), null);

  const img1 = "![Image](file:///tmp/1.jpg)";
  const img2 = "![Image](file:///tmp/2.jpg)";
  const img3 = "![Image](file:///tmp/3.png)";
  const snapshot = computeTurnProcessSnapshot([
    { kind: "user_message", id: "u1", at: 1000, seq: 1, order: 1, text: "Check screenshots" },
    { kind: "assistant_message", id: "a0", at: 1100, seq: 2, order: 2, text: "明白，先看图。" },
    { kind: "tool_call", id: "t1", at: 1200, seq: 3, order: 3, payload: { name: "read", status: "completed" } },
    { kind: "assistant_message", id: "a1", at: 1300, seq: 4, order: 4, text: img1 },
    { kind: "tool_call", id: "t2", at: 1400, seq: 5, order: 5, payload: { name: "read", status: "completed" } },
    { kind: "assistant_message", id: "a2", at: 1500, seq: 6, order: 6, text: img2 },
    { kind: "reasoning", id: "r1", at: 1600, seq: 7, order: 7, text: "Looking at image 3" },
    { kind: "assistant_message", id: "a3", at: 1700, seq: 8, order: 8, text: img3 },
    { kind: "assistant_message", id: "a4", at: 1800, seq: 9, order: 9, text: "你说得对，都没加。" },
  ]);

  assert.equal(snapshot.imageBatches.length, 1);
  assert.equal(snapshot.imageBatches[0].images.length, 3);

  const leader = matchAssistantImageBatch(snapshot, img1, 1300);
  assert.equal(leader.kind, "leader");
  assert.deepEqual(
    leader.images.map((i) => i.src),
    ["file:///tmp/1.jpg", "file:///tmp/2.jpg", "file:///tmp/3.png"],
  );
  assert.deepEqual(matchAssistantImageBatch(snapshot, img2, 1500), { kind: "follower" });
  assert.deepEqual(matchAssistantImageBatch(snapshot, img3, 1700), { kind: "follower" });
});
