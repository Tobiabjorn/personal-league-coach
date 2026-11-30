// Challenger benchmark, per role: sampled live from the Challenger ladder.
// We pull recent ranked games from a random sample of Challenger players and
// average every performance in them that belongs to someone on the Challenger
// ladder, grouped by the role they played — a real "what good looks like"
// profile for whichever role the user is playing. Cached to disk; rebuild on
// demand.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as riot from "./riot.js";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "benchmark-challenger.json");
const SEED_PLAYERS = 40; // players whose match lists seed the sample
const GAMES_PER_SEED = 4;
const MAX_MATCHES = 140; // bounds build time on a rate-limited key (~4 min)
const MIN_ROWS_PER_ROLE = 15; // below this a role's averages are noise

const ROLES = ["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"];

let job = { running: false, done: 0, total: 0, note: null, error: null };

export function benchmarkJob() {
  return job;
}

export async function loadBenchmark() {
  try {
    return JSON.parse(await fs.readFile(FILE, "utf8"));
  } catch {
    return null;
  }
}

// The Challenger averages for one role, or null when that role wasn't sampled.
// Benchmarks written before the per-role rebuild only hold ADC numbers.
export function benchmarkMetrics(benchmark, role) {
  if (!benchmark || !role) return null;
  if (benchmark.roles) return benchmark.roles[role]?.metrics ?? null;
  return role === "BOTTOM" ? benchmark.metrics ?? null : null;
}

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// Every row in a match that belongs to a Challenger-ladder player.
function challengerRows(match, ladder) {
  const info = match.info;
  const minutes = info.gameDuration / 60;
  const rows = [];
  for (const p of info.participants) {
    if (!ROLES.includes(p.teamPosition) || !ladder.has(p.puuid)) continue;
    const team = info.participants.filter((t) => t.teamId === p.teamId);
    const teamKills = team.reduce((s, t) => s + t.kills, 0);
    const teamDamage = team.reduce((s, t) => s + t.totalDamageDealtToChampions, 0);
    const cs = p.totalMinionsKilled + p.neutralMinionsKilled;
    rows.push({
      role: p.teamPosition,
      name: p.riotIdGameName ?? "?",
      csPerMin: cs / minutes,
      kda: p.deaths === 0 ? p.kills + p.assists : (p.kills + p.assists) / p.deaths,
      deaths: p.deaths,
      killParticipation: teamKills ? ((p.kills + p.assists) / teamKills) * 100 : null,
      visionPerMin: p.visionScore / minutes,
      controlWards: p.visionWardsBoughtInGame ?? null,
      damageShare: teamDamage ? (p.totalDamageDealtToChampions / teamDamage) * 100 : null,
      goldPerMin: p.goldEarned / minutes,
    });
  }
  return rows;
}

const METRIC_KEYS = [
  "csPerMin", "kda", "deaths", "killParticipation", "visionPerMin", "controlWards", "damageShare", "goldPerMin",
];

function averages(rows) {
  const out = {};
  for (const key of METRIC_KEYS) {
    const values = rows.map((r) => r[key]).filter((v) => v != null);
    out[key] = values.length ? round(values.reduce((s, v) => s + v, 0) / values.length) : null;
  }
  return out;
}

export async function buildBenchmark() {
  if (job.running) return job;
  job = { running: true, done: 0, total: SEED_PLAYERS, note: "Reading the Challenger ladder…", error: null };
  try {
    const league = await riot.getChallengerLeague();
    const ladder = new Set(league.entries.map((e) => e.puuid));
    const seeds = [...league.entries].sort(() => Math.random() - 0.5).slice(0, SEED_PLAYERS);

    // Phase 1: recent ranked games of the seed players (deduped — Challenger
    // players share lobbies constantly).
    const matchIds = new Set();
    for (const entry of seeds) {
      try {
        const ids = await riot.getMatchIds(entry.puuid, { count: GAMES_PER_SEED, queue: 420 });
        ids.forEach((id) => matchIds.add(id));
      } catch {}
      job.done += 1;
      job.note = `Finding Challenger games… ${job.done}/${SEED_PLAYERS}`;
    }

    // Phase 2: harvest every Challenger player's row from those games.
    const ids = [...matchIds].slice(0, MAX_MATCHES);
    job.total = ids.length;
    job.done = 0;
    job.note = null;
    const rows = [];
    for (const id of ids) {
      try {
        const match = await riot.getMatchUncached(id);
        if ((match.info?.gameDuration ?? 0) >= 300) rows.push(...challengerRows(match, ladder));
      } catch {}
      job.done += 1;
    }
    if (!rows.length) throw new Error("No Challenger games found in the sample — try rebuilding.");

    const roles = {};
    for (const role of ROLES) {
      const roleRows = rows.filter((r) => r.role === role);
      if (roleRows.length < MIN_ROWS_PER_ROLE) continue;
      roles[role] = {
        sampleGames: roleRows.length,
        sampledPlayers: new Set(roleRows.map((r) => r.name)).size,
        metrics: averages(roleRows),
      };
    }
    if (!Object.keys(roles).length) throw new Error("Sample too small for any role — try rebuilding.");

    const benchmark = {
      tier: "CHALLENGER",
      region: (process.env.RIOT_PLATFORM || "euw1").replace(/\d+$/, "").toUpperCase(),
      createdAt: Date.now(),
      sampleGames: rows.length,
      sampledMatches: ids.length,
      roles,
    };
    await fs.mkdir(path.dirname(FILE), { recursive: true });
    await fs.writeFile(FILE, JSON.stringify(benchmark, null, 2));
  } catch (err) {
    job.error = err.message;
  } finally {
    job.running = false;
  }
  return job;
}
