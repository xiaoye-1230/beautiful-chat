import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { usePaseo } from "@getpaseo/plugin/client";
import type { PluginPaseoApi } from "@getpaseo/plugin/client";
import type { ReasoningTraceData, ToolCalloutData } from "../../shared/contracts";
import {
  buildToolCallPayload,
  buildToolCalloutData,
  shouldKeepToolWhenHidden,
  type ToolCallPayload,
  type ToolCallSourceItem,
} from "../tool-call-data";
import { toTaskListData } from "./checklist-live";
import { Glyph } from "./glyph";
import { parseMarkdown } from "./markdown/parse";
import { Rotate } from "./motion";
import { PulseDot } from "./pulse-dot";
import { ReasoningTrace } from "./reasoning-trace";
import { unselectable } from "./selection";
import { TaskList } from "./task-list";
import type { ExtendedThemeTokens } from "./theme-tokens";
import { ToolCallout } from "./tool-callouts";

type PaseoApi = PluginPaseoApi;
type PaseoAgentTimelineSubscription = ReturnType<
  ReturnType<PluginPaseoApi["agents"]["ref"]>["timeline"]["subscribe"]
>;

export interface TurnFeedEntry {
  kind: "user_message" | "assistant_message" | "tool_call" | "reasoning" | "todo";
  id: string;
  at: number;
  seq?: number;
  order: number;
  messageId?: string;
  clientMessageId?: string;
  text?: string;
  payload?: ToolCallPayload;
  todoItems?: Array<Record<string, unknown>>;
}

export interface TurnUserAnchor {
  turnIndex: number;
  at: number;
  seq?: number;
  order: number;
  messageId?: string;
  clientMessageId?: string;
  text: string;
}

export type TurnProcessItem =
  | {
      kind: "tool_call";
      id: string;
      at: number;
      payload: ToolCallPayload;
      callout: ToolCalloutData;
    }
  | {
      kind: "reasoning";
      id: string;
      at: number;
      text: string;
    }
  | {
      kind: "todo";
      id: string;
      at: number;
      items: Array<Record<string, unknown>>;
    };

export interface TurnProcessGroup {
  turnIndex: number;
  anchor?: TurnUserAnchor;
  items: TurnProcessItem[];
  hasRunningTool: boolean;
  hasAssistantReply: boolean;
}

export interface AssistantImageRef {
  src: string;
  alt: string;
}

export interface AssistantImageBatch {
  id: string;
  members: Array<{ text: string; at: number }>;
  images: AssistantImageRef[];
}

export type AssistantImageBatchRole =
  | { kind: "leader"; images: AssistantImageRef[] }
  | { kind: "follower" }
  | { kind: "standalone" };

export interface TurnProcessSnapshot {
  turns: TurnProcessGroup[];
  latestTurnIndex: number;
  imageBatches: AssistantImageBatch[];
}

/**
 * Returns the image spans when an assistant message consists solely of one or
 * more Markdown images (the format Paseo's daemon emits for viewed images or
 * tool screenshots), or `null` if the message contains any prose or other block.
 */
export function extractPureImageMessage(text: string): AssistantImageRef[] | null {
  if (!text.includes("![")) return null;
  const blocks = parseMarkdown(text, { marks: false, prompt: false });
  if (blocks.length === 0) return null;
  const images: AssistantImageRef[] = [];
  for (const block of blocks) {
    if (block.kind !== "paragraph") return null;
    for (const span of block.spans) {
      if (span.kind === "image") {
        images.push({ src: span.src, alt: span.alt });
      } else if (span.kind === "text" && span.text.trim() === "") {
        continue;
      } else {
        return null;
      }
    }
  }
  return images.length > 0 ? images : null;
}

export interface UserMessageMatchTarget {
  messageId?: string;
  clientMessageId?: string;
  text: string;
  timestampMs: number;
}

interface Feed {
  users: number;
  snapshot?: TurnProcessSnapshot;
  stop: () => void;
}

const feeds = new Map<string, Feed>();
const listeners = new Set<() => void>();
let notifyQueued = false;

const PAGE = 200;
const MAX_PAGES = 5;
const MATCH_TIME_WINDOW_MS = 60_000;

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  if (notifyQueued) return;
  notifyQueued = true;
  queueMicrotask(() => {
    notifyQueued = false;
    for (const listener of listeners) listener();
  });
}

function compareEntries(a: TurnFeedEntry, b: TurnFeedEntry): number {
  if (a.seq !== undefined && b.seq !== undefined && a.seq !== b.seq) {
    return a.seq - b.seq;
  }
  if (a.at !== b.at) return a.at - b.at;
  return a.order - b.order;
}

/**
 * Partitions observed timeline entries into turns anchored by `user_message`
 * items, collecting the hidden intermediate steps (routine tool calls,
 * reasoning blocks, and the latest checklist) for each turn.
 */
export function computeTurnProcessSnapshot(
  entries: Iterable<TurnFeedEntry>,
): TurnProcessSnapshot {
  const ordered = [...entries].sort(compareEntries);
  const turns: TurnProcessGroup[] = [];
  const imageBatches: AssistantImageBatch[] = [];
  let currentImageBatch: AssistantImageBatch | null = null;
  let current: TurnProcessGroup | null = null;
  let turnIndex = 0;

  const ensureTurn = (): TurnProcessGroup => {
    if (!current) {
      current = {
        turnIndex,
        items: [],
        hasRunningTool: false,
        hasAssistantReply: false,
      };
      turns.push(current);
    }
    return current;
  };

  for (const entry of ordered) {
    if (entry.kind === "user_message") {
      currentImageBatch = null;
      turnIndex += 1;
      current = {
        turnIndex,
        anchor: {
          turnIndex,
          at: entry.at,
          seq: entry.seq,
          order: entry.order,
          messageId: entry.messageId,
          clientMessageId: entry.clientMessageId,
          text: entry.text ?? "",
        },
        items: [],
        hasRunningTool: false,
        hasAssistantReply: false,
      };
      turns.push(current);
      continue;
    }

    const turn = ensureTurn();
    if (entry.kind === "assistant_message") {
      const text = entry.text ?? "";
      const pureImages = extractPureImageMessage(text);
      if (pureImages) {
        if (!currentImageBatch) {
          currentImageBatch = {
            id: entry.id,
            members: [],
            images: [],
          };
          imageBatches.push(currentImageBatch);
        }
        currentImageBatch.members.push({ text, at: entry.at });
        currentImageBatch.images.push(...pureImages);
        continue;
      }
      if (text.trim().length > 0) {
        currentImageBatch = null;
        turn.hasAssistantReply = true;
      }
      continue;
    }

    if (entry.kind === "tool_call" && entry.payload) {
      if (shouldKeepToolWhenHidden(entry.payload)) {
        currentImageBatch = null;
        continue;
      }
      const callout = buildToolCalloutData(entry.payload);
      const displayCallout: ToolCalloutData =
        callout.tool === "system" ? { ...callout, tool: "note" } : callout;
      if (displayCallout.status === "running") {
        turn.hasRunningTool = true;
      }
      turn.items.push({
        kind: "tool_call",
        id: entry.id,
        at: entry.at,
        payload: entry.payload,
        callout: displayCallout,
      });
      continue;
    }

    if (entry.kind === "reasoning") {
      const text = (entry.text ?? "").trim();
      if (!text) continue;
      const last = turn.items[turn.items.length - 1];
      if (
        last &&
        last.kind === "reasoning" &&
        (last.text === text || (text.startsWith(last.text) && Math.abs(entry.at - last.at) <= 5_000))
      ) {
        last.text = text;
        last.at = entry.at;
        continue;
      }
      turn.items.push({
        kind: "reasoning",
        id: entry.id,
        at: entry.at,
        text,
      });
      continue;
    }

    if (entry.kind === "todo" && entry.todoItems && entry.todoItems.length > 0) {
      const existingIndex = turn.items.findIndex((item) => item.kind === "todo");
      const nextTodo: TurnProcessItem = {
        kind: "todo",
        id: entry.id,
        at: entry.at,
        items: entry.todoItems,
      };
      if (existingIndex >= 0) {
        turn.items[existingIndex] = nextTodo;
      } else {
        turn.items.push(nextTodo);
      }
    }
  }

  return {
    turns,
    latestTurnIndex: turns.length > 0 ? turns[turns.length - 1]!.turnIndex : 0,
    imageBatches,
  };
}

/**
 * Resolves whether a pure-image assistant message leads a merged horizontal
 * strip, is folded into an earlier leader, or renders standalone while the
 * feed is still backfilling.
 */
export function matchAssistantImageBatch(
  snapshot: TurnProcessSnapshot | undefined,
  text: string,
  timestampMs: number,
): AssistantImageBatchRole {
  if (!snapshot) return { kind: "standalone" };
  let bestBatch: AssistantImageBatch | null = null;
  let bestMemberIndex = -1;
  let bestDiff = Infinity;

  for (const batch of snapshot.imageBatches) {
    for (let i = 0; i < batch.members.length; i++) {
      const member = batch.members[i]!;
      if (member.text !== text) continue;
      const diff = Math.abs(member.at - timestampMs);
      if (diff <= MATCH_TIME_WINDOW_MS && diff < bestDiff) {
        bestBatch = batch;
        bestMemberIndex = i;
        bestDiff = diff;
      }
    }
  }

  if (!bestBatch || bestMemberIndex < 0) return { kind: "standalone" };
  if (bestMemberIndex === 0) return { kind: "leader", images: bestBatch.images };
  return { kind: "follower" };
}

export function useAssistantImageBatch(
  agentId: string,
  text: string,
  timestampMs: number,
  enabled: boolean,
): AssistantImageBatchRole {
  const paseo = usePaseo();
  useEffect(() => (enabled ? acquireTurnProcessFeed(paseo, agentId) : undefined), [
    enabled,
    paseo,
    agentId,
  ]);
  const readSnapshot = useCallback(() => feeds.get(agentId)?.snapshot, [agentId]);
  const snapshot = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
  return useMemo(
    () => (enabled ? matchAssistantImageBatch(snapshot, text, timestampMs) : { kind: "standalone" }),
    [enabled, snapshot, text, timestampMs],
  );
}

/** Matches a rendered `user_message` row to its turn group in the feed. */
export function matchTurnForUserMessage(
  snapshot: TurnProcessSnapshot | undefined,
  target: UserMessageMatchTarget,
): TurnProcessGroup | null {
  if (!snapshot) return null;
  if (target.messageId) {
    const byId = snapshot.turns.find((turn) => turn.anchor?.messageId === target.messageId);
    if (byId) return byId;
  }
  if (target.clientMessageId) {
    const byClientId = snapshot.turns.find(
      (turn) => turn.anchor?.clientMessageId === target.clientMessageId,
    );
    if (byClientId) return byClientId;
  }

  const normalized = target.text.trim();
  let best: TurnProcessGroup | null = null;
  let bestDiff = Infinity;
  for (const turn of snapshot.turns) {
    const anchor = turn.anchor;
    if (!anchor) continue;
    if (anchor.text.trim() !== normalized) continue;
    const diff = Math.abs(anchor.at - target.timestampMs);
    if (diff <= MATCH_TIME_WINDOW_MS && diff < bestDiff) {
      best = turn;
      bestDiff = diff;
    }
  }
  return best;
}

/** Builds a concise, human-readable one-line summary for a folded turn. */
export function formatTurnProcessSummary(
  turn: TurnProcessGroup,
  isRunning: boolean,
): string {
  let reads = 0;
  let edits = 0;
  let commands = 0;
  let otherTools = 0;
  let reasonings = 0;
  let todos = 0;

  for (const item of turn.items) {
    if (item.kind === "reasoning") {
      reasonings += 1;
      continue;
    }
    if (item.kind === "todo") {
      todos += 1;
      continue;
    }
    const kind = item.callout.tool;
    if (kind === "read") reads += 1;
    else if (kind === "edit" || kind === "write") edits += 1;
    else if (kind === "bash" || kind === "shell" || kind === "git") commands += 1;
    else otherTools += 1;
  }

  const toolParts: string[] = [];
  if (reads > 0) toolParts.push(`读取了 ${reads} 个文件`);
  if (edits > 0) toolParts.push(`修改了 ${edits} 个文件`);
  if (commands > 0) toolParts.push(`执行了 ${commands} 条命令`);
  if (otherTools > 0) {
    toolParts.push(
      toolParts.length > 0 ? `使用了 ${otherTools} 个其他工具` : `使用了 ${otherTools} 个工具`,
    );
  }

  const parts = [...toolParts];
  if (reasonings > 0) {
    if (parts.length === 0) {
      if (isRunning) return "正在思考…";
      parts.push(reasonings === 1 ? "思考过程" : `思考过程（${reasonings} 段）`);
    } else {
      parts.push(`${reasonings} 段思考`);
    }
  }
  if (parts.length === 0 && todos > 0) {
    parts.push("更新了任务清单");
  }

  const summary = parts.join("、");
  if (!summary) return isRunning ? "正在处理…" : "工作过程";
  return isRunning ? `正在处理 · ${summary}` : summary;
}

type RawFeedItem = Record<string, unknown> & { type: string };
type NoteItem = (item: RawFeedItem, timestamp: string, seq?: number, liveEvent?: boolean) => void;

async function backfill(
  paseo: PaseoApi,
  agentId: string,
  live: () => boolean,
  note: NoteItem,
): Promise<void> {
  const timeline = paseo.agents.ref(agentId).timeline;
  let page = await timeline.refetch({ direction: "tail", limit: PAGE });
  for (let pages = 1; live(); pages++) {
    for (const entry of page.entries) {
      note(entry.item as RawFeedItem, entry.timestamp, entry.seqEnd, false);
    }
    if (!page.hasOlder) return;
    if (!page.startCursor || pages >= MAX_PAGES) return;
    page = await timeline.refetch({ direction: "before", cursor: page.startCursor, limit: PAGE });
  }
}

function acquireTurnProcessFeed(paseo: PaseoApi, agentId: string): () => void {
  let feed = feeds.get(agentId);
  if (!feed) {
    const timeline = paseo.agents.ref(agentId).timeline;
    const created: Feed = { users: 0, stop: () => {} };
    feeds.set(agentId, created);
    let live = true;
    let attempt = 0;
    let retryDelay = 500;
    let retry: NodeJS.Timeout | undefined;
    let release: PaseoAgentTimelineSubscription | undefined;

    const connect = () => {
      retry = undefined;
      const current = ++attempt;
      const active = () => live && attempt === current;
      const entries = new Map<string, TurnFeedEntry>();
      let order = 0;
      let ready = false;
      let scanned = false;
      let scan = 0;

      const publish = () => {
        created.snapshot = computeTurnProcessSnapshot(entries.values());
        notify();
      };

      const note: NoteItem = (item, timestamp, seq, liveEvent = false) => {
        if (!active()) return;
        const type = item.type;
        if (
          type !== "user_message" &&
          type !== "assistant_message" &&
          type !== "tool_call" &&
          type !== "reasoning" &&
          type !== "todo"
        ) {
          return;
        }
        const at = Date.parse(timestamp);
        if (!Number.isFinite(at)) return;

        if (type === "user_message") {
          const messageId = typeof item.messageId === "string" ? item.messageId : undefined;
          const clientMessageId =
            typeof item.clientMessageId === "string" ? item.clientMessageId : undefined;
          const text = typeof item.text === "string" ? item.text : "";
          const id = messageId
            ? `user:${messageId}`
            : seq !== undefined
              ? `user:seq:${seq}`
              : `user:${at}:${text.slice(0, 32)}`;
          const prev = entries.get(id);
          entries.set(id, {
            kind: "user_message",
            id,
            at: prev?.at ?? at,
            seq: prev?.seq ?? seq,
            order: prev?.order ?? order++,
            messageId: messageId ?? prev?.messageId,
            clientMessageId: clientMessageId ?? prev?.clientMessageId,
            text,
          });
        } else if (type === "assistant_message") {
          const text = typeof item.text === "string" ? item.text : "";
          const id = seq !== undefined ? `assistant:${seq}` : `assistant:${at}:${text.length}`;
          const prev = entries.get(id);
          entries.set(id, {
            kind: "assistant_message",
            id,
            at: prev?.at ?? at,
            seq: prev?.seq ?? seq,
            order: prev?.order ?? order++,
            text,
          });
        } else if (type === "tool_call") {
          const callId = typeof item.callId === "string" && item.callId ? item.callId : undefined;
          const name = typeof item.name === "string" ? item.name : "tool";
          const status = typeof item.status === "string" ? item.status : "completed";
          const source: ToolCallSourceItem = {
            name,
            status,
            detail: item.detail,
            callId,
            error: item.error,
            metadata:
              item.metadata && typeof item.metadata === "object" && !Array.isArray(item.metadata)
                ? (item.metadata as Record<string, unknown>)
                : undefined,
          };
          const phase = liveEvent && status === "running" ? "streaming" : "complete";
          const payload = buildToolCallPayload(source, phase);
          const id = callId
            ? `tool:${callId}`
            : seq !== undefined
              ? `tool:seq:${seq}`
              : `tool:${at}:${name}`;
          const prev = entries.get(id);
          entries.set(id, {
            kind: "tool_call",
            id,
            at: prev?.at ?? at,
            seq: prev?.seq ?? seq,
            order: prev?.order ?? order++,
            payload,
          });
        } else if (type === "reasoning") {
          const text = typeof item.text === "string" ? item.text : "";
          const id = seq !== undefined ? `reasoning:${seq}` : `reasoning:${at}:${text.slice(0, 24)}`;
          const prev = entries.get(id);
          entries.set(id, {
            kind: "reasoning",
            id,
            at: prev?.at ?? at,
            seq: prev?.seq ?? seq,
            order: prev?.order ?? order++,
            text,
          });
        } else if (type === "todo") {
          const todoItems = Array.isArray(item.items)
            ? (item.items as Array<Record<string, unknown>>)
            : [];
          const id = seq !== undefined ? `todo:${seq}` : `todo:${at}`;
          const prev = entries.get(id);
          entries.set(id, {
            kind: "todo",
            id,
            at: prev?.at ?? at,
            seq: prev?.seq ?? seq,
            order: prev?.order ?? order++,
            todoItems,
          });
        }

        if (scanned) publish();
      };

      const fail = () => {
        if (!active()) return;
        attempt += 1;
        release?.();
        release = undefined;
        retry = setTimeout(connect, retryDelay);
        retryDelay = Math.min(retryDelay * 2, 10_000);
      };

      const rescan = () => {
        const currentScan = ++scan;
        entries.clear();
        order = 0;
        scanned = false;
        if (!ready) return;
        void backfill(paseo, agentId, () => active() && scan === currentScan, note)
          .then(() => {
            if (!active() || scan !== currentScan) return;
            scanned = true;
            retryDelay = 500;
            publish();
          })
          .catch(() => {
            if (scan === currentScan) fail();
          });
      };

      try {
        const observation = timeline.subscribe((event) => {
          if (!active()) return;
          if (event.event.type === "error") {
            fail();
          } else if (
            event.event.type === "replacement" ||
            event.event.type === "subscription_restored"
          ) {
            rescan();
          } else if (event.event.type === "timeline" && "timestamp" in event) {
            note(event.event.item as RawFeedItem, event.timestamp, event.seq, true);
          }
        });
        if (!active()) {
          observation();
          void observation.ready.catch(() => {});
        } else {
          release = observation;
          void observation.ready
            .then(() => {
              if (!active()) return;
              ready = true;
              rescan();
            })
            .catch(fail);
        }
      } catch {
        fail();
      }
    };

    created.stop = () => {
      live = false;
      attempt += 1;
      clearTimeout(retry);
      release?.();
    };
    feed = created;
    connect();
  }
  feed.users += 1;
  const owned = feed;
  return () => {
    owned.users -= 1;
    if (owned.users > 0) return;
    owned.stop();
    feeds.delete(agentId);
  };
}

function buildReasoningTraceData(item: Extract<TurnProcessItem, { kind: "reasoning" }>, active: boolean): ReasoningTraceData {
  const paragraphs = item.text.split("\n\n").filter(Boolean);
  const steps = paragraphs.map((paragraph, index) => ({
    id: `${item.id}-s${index}`,
    number: index + 1,
    status: active && index === paragraphs.length - 1 ? ("active" as const) : ("completed" as const),
    content: paragraph,
  }));
  return {
    id: item.id,
    agentModel: "",
    durationMs: 0,
    totalTokens: Math.round(item.text.length / 4),
    status: active ? "thinking" : "completed",
    steps:
      steps.length > 0
        ? steps
        : [
            {
              id: `${item.id}-s0`,
              number: 1,
              title: "Thought Process",
              status: active ? "active" : "completed",
              content: item.text,
            },
          ],
  };
}

export interface TurnProcessBarProps {
  agentId: string;
  anchor: UserMessageMatchTarget;
  tokens: ExtendedThemeTokens;
  agentRunning: boolean;
  onRevealPath?: (path: string) => void;
}

/**
 * Per-turn collapsible summary row rendered right below a user prompt bubble.
 * Stays collapsed by default both while running and after completion; clicking
 * expands only this turn's reasoning, tool calls, and checklist in place.
 */
export function TurnProcessBar({
  agentId,
  anchor,
  tokens,
  agentRunning,
  onRevealPath,
}: TurnProcessBarProps) {
  const paseo = usePaseo();
  useEffect(() => acquireTurnProcessFeed(paseo, agentId), [paseo, agentId]);
  const readSnapshot = useCallback(() => feeds.get(agentId)?.snapshot, [agentId]);
  const snapshot = useSyncExternalStore(subscribe, readSnapshot, readSnapshot);
  const [expanded, setExpanded] = useState(false);

  const turn = useMemo(
    () => matchTurnForUserMessage(snapshot, anchor),
    [snapshot, anchor.messageId, anchor.clientMessageId, anchor.text, anchor.timestampMs],
  );

  if (!turn || turn.items.length === 0) return null;

  const isLatest = snapshot !== undefined && turn.turnIndex === snapshot.latestTurnIndex;
  const isTurnRunning = turn.hasRunningTool || (isLatest && agentRunning && !turn.hasAssistantReply);
  const summary = formatTurnProcessSummary(turn, isTurnRunning);
  const expandSingleReasoning = turn.items.length === 1 && turn.items[0]?.kind === "reasoning";

  return (
    <View style={styles.container}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((value) => !value)}
        style={({ pressed }) => [
          styles.summaryRow,
          { backgroundColor: pressed ? tokens.surface1 : "transparent" },
        ]}
      >
        <Rotate active={expanded} degrees={90}>
          <Glyph name="ChevronRight" size={13} color={tokens.foregroundSubtle} />
        </Rotate>
        {isTurnRunning ? <PulseDot color={tokens.accent} size={6} active /> : null}
        <Text
          numberOfLines={1}
          style={[
            styles.summaryText,
            {
              fontFamily: tokens.fontUi,
              fontSize: tokens.fs(12.5),
              lineHeight: tokens.fs(18),
              color: tokens.foregroundMuted,
            },
          ]}
        >
          {summary}
        </Text>
      </Pressable>
      {expanded ? (
        <View style={[styles.expandedList, { borderLeftColor: tokens.borderSubtle }]}>
          {turn.items.map((item) => {
            if (item.kind === "reasoning") {
              return (
                <ReasoningTrace
                  key={item.id}
                  data={buildReasoningTraceData(item, isTurnRunning)}
                  tokens={tokens}
                  defaultExpanded={expandSingleReasoning}
                />
              );
            }
            if (item.kind === "todo") {
              return <TaskList key={item.id} data={toTaskListData(item.items)} tokens={tokens} />;
            }
            return (
              <ToolCallout
                key={item.id}
                data={item.callout}
                tokens={tokens}
                defaultExpanded={false}
                onRevealPath={onRevealPath}
                startedAt={item.at}
              />
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginTop: 10,
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 6,
    paddingVertical: 4,
    paddingHorizontal: 6,
    marginLeft: -6,
    borderRadius: 6,
    ...unselectable,
  },
  summaryText: {
    flexShrink: 1,
  },
  expandedList: {
    marginTop: 8,
    paddingLeft: 12,
    borderLeftWidth: 2,
    gap: 8,
  },
});
