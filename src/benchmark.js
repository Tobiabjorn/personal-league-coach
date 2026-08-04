// Challenger ADC benchmark: sampled live from the EUW Challenger ladder.
// We pull recent ranked games from a random sample of Challenger players and
// average every ADC performance found in them — a real "what good looks like"
// profile to compare the user against. Cached to disk; rebuild on demand.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as riot from "./riot.js";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "benchmark-challenger.json");
const TARGET_MAINS = 30;
const GAMES_PER_MAIN = 5;
const MAX_MATCHES = 120; // bounds build time on a rate-limited dev key
const MAX_CANDIDATES = 150; // how far down the ladder to look for mains

// Numeric champion ids for marksmen — used to qualify a player as an ADC main
// from their top champion mastery.
const ADC_CHAMPION_IDS = new Set([
  22,   // Ashe
  51,   // Caitlyn
  119,  // Draven
  81,   // Ezreal
  202,  // Jhin
  222,  // Jinx
  145,  // Kai'Sa
  429,  // Kalista
  96,   // Kog'Maw
  236,  // Lucian
  21,   // Miss Fortune
  895,  // Nilah
  360,  // Samira
  15,   // Sivir
  901,  // Smolder
  18,   // Tristana
  29,   // Twitch
  110,  // Varus
  67,   // Vayne
  498,  // Xayah
  221,  // Zeri
  523,  // Aphelios
]);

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

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

// Extract only the given players' bot-lane rows from a match.
function adcRows(match, mainPuuids) {
  const info = match.info;
  const minutes = info.gameDuration / 60;
  const rows = [];
  for (const p of info.participants) {
    if (p.teamPosition !== "BOTTOM" || !mainPuuids.has(p.puuid)) continue;
    const team = info.participants.filter((t) => t.teamId === p.teamId);
    const teamKills = team.reduce((s, t) => s + t.kills, 0);
    const teamDamage = team.reduce((s, t) => s + t.totalDamageDealtToChampions, 0);
    const cs = p.totalMinionsKilled + p.neutralMinionsKilled;
    rows.push({
      name: p.riotIdGameName ?? "?",
      csPerMin: cs / minutes,
      kda: p.deaths === 0 ? p.kills + p.assists : (p.kills + p.assists) / p.deaths,
      deaths: p.deaths,
      killParticipation: teamKills ? ((p.kills + p.assists) / teamKills) * 100 : null,
      visionPerMin: p.visionScore / minutes,
      damageShare: teamDamage ? (p.totalDamageDealtToChampions / teamDamage) * 100 : null,
      goldPerMin: p.goldEarned / minutes,
    });
  }
  return rows;
}

export async function buildBenchmark() {
  if (job.running) return job;
  job = { running: true, done: 0, total: TARGET_MAINS, note: "Finding ADC mains…", error: null };
  try {
    const league = await riot.getChallengerLeague();
    const candidates = league.entries.sort(() => Math.random() - 0.5);

    // Phase 1: qualify ADC mains — at least 2 of their top-3 mastery champions
    // must be marksmen. One cheap request per candidate; cap the search.
    const mains = [];
    for (const entry of candidates.slice(0, MAX_CANDIDATES)) {
      if (mains.length >= TARGET_MAINS) break;
      try {
        const top = await riot.getTopMastery(entry.puuid, 3);
        const adcCount = top.filter((m) => ADC_CHAMPION_IDS.has(m.championId)).length;
        if (adcCount >= 2) {
          mains.push(entry.puuid);
          job.done = mains.length;
          job.note = `Finding ADC mains… ${mains.length}/${TARGET_MAINS}`;
        }
      } catch {}
    }
    if (mains.length < 5) throw new Error("Couldn't find enough Challenger ADC mains — try again.");
    const mainPuuids = new Set(mains);

    // Phase 2: their recent ranked games (deduped — mains often share lobbies).
    const matchIds = new Set();
    for (const puuid of mains) {
      try {
        const ids = await riot.getMatchIds(puuid, { count: GAMES_PER_MAIN, queue: 420 });
        ids.forEach((id) => matchIds.add(id));
      } catch {}
    }

    // Phase 3: harvest only the qualified mains' own bot-lane performances.
    const ids = [...matchIds].slice(0, MAX_MATCHES);
    job.total = ids.length;
    job.done = 0;
    job.note = null;
    const rows = [];
    for (const id of ids) {
      try {
        const match = await riot.getMatchUncached(id);
        if ((match.info?.gameDuration ?? 0) >= 300) rows.push(...adcRows(match, mainPuuids));
      } catch {}
      job.done += 1;
    }
    if (!rows.length) throw new Error("No ADC games found in the sample — try rebuilding.");

    const avg = (key) => {
      const values = rows.map((r) => r[key]).filter((v) => v != null);
      return round(values.reduce((s, v) => s + v, 0) / values.length);
    };
    const benchmark = {
      tier: "CHALLENGER",
      region: "EUW",
      createdAt: Date.now(),
      sampleGames: rows.length,
      sampledMains: mains.length,
      sampledPlayers: [...new Set(rows.map((r) => r.name))].slice(0, 12),
      metrics: {
        csPerMin: avg("csPerMin"),
        kda: avg("kda"),
        deaths: avg("deaths"),
        killParticipation: avg("killParticipation"),
        visionPerMin: avg("visionPerMin"),
        damageShare: avg("damageShare"),
        goldPerMin: avg("goldPerMin"),
      },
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
