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
