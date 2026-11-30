// Saved coaching output. Reports cost an API call and are worth keeping, so
// they're written to disk and reloaded on startup instead of regenerating
// every time the app opens.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "reports.json");
const MAX_KEPT = 40;

async function readAll() {
  try {
    return JSON.parse(await fs.readFile(FILE, "utf8"));
  } catch {
    return [];
  }
}

async function writeAll(list) {
  await fs.mkdir(path.dirname(FILE), { recursive: true });
  await fs.writeFile(FILE, JSON.stringify(list.slice(0, MAX_KEPT), null, 2));
}

/** kind: "season" (whole-history review) | "postgame" (single match) */
export async function saveReport({ kind, text, matchId = null, meta = null }) {
  if (!text?.trim()) return null;
  const list = await readAll();
  const entry = { id: `${Date.now()}`, kind, matchId, meta, text, createdAt: Date.now() };
  // one stored review per match; season reviews keep their history
  const filtered = matchId ? list.filter((r) => r.matchId !== matchId) : list;
  await writeAll([entry, ...filtered]);
  return entry;
}

export async function latestReport(kind = "season") {
  const list = await readAll();
  return list.find((r) => r.kind === kind) ?? null;
}

export async function reportForMatch(matchId) {
  const list = await readAll();
  return list.find((r) => r.matchId === matchId) ?? null;
}

export async function allReports() {
  return readAll();
}

// --- chat transcript ---------------------------------------------------------
const CHAT_FILE = path.join(path.dirname(FILE), "chat.json");
const MAX_TURNS = 60; // keeps the file (and the replayed context) bounded

// A stored transcript is replayed under a system prompt that changes every
// turn and gets trimmed from the front, and a thinking block is only valid in
// the exact conversation that produced it. The model needs those blocks while
// it is mid tool-loop, not afterwards, so finished turns are stored without
// them.
function withoutThinking(message) {
  if (!Array.isArray(message.content)) return message;
  return {
    ...message,
    content: message.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking"),
  };
}

// Trims to roughly the last MAX_TURNS messages, but only ever cuts at a message
// the player typed. Cutting anywhere else can leave a tool result whose tool
// call was dropped, which the API rejects — and the chat would stay broken.
export function trimChat(messages) {
  if (messages.length <= MAX_TURNS) return messages;
  for (let i = messages.length - MAX_TURNS; i < messages.length; i++) {
    if (messages[i].role === "user" && typeof messages[i].content === "string") return messages.slice(i);
  }
  return messages;
}

// Stripped on load as well: transcripts saved by older versions still hold them.
export async function loadChat() {
  try {
    return JSON.parse(await fs.readFile(CHAT_FILE, "utf8")).map(withoutThinking);
  } catch {
    return [];
  }
}

export async function saveChat(messages) {
  const durable = trimChat(messages.map(withoutThinking)).filter(
    (m) => !Array.isArray(m.content) || m.content.length
  );
  await fs.mkdir(path.dirname(CHAT_FILE), { recursive: true });
  await fs.writeFile(CHAT_FILE, JSON.stringify(durable, null, 2));
}

export async function clearChat() {
  await fs.rm(CHAT_FILE, { force: true });
}
