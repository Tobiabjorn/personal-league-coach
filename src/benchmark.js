// Challenger ADC benchmark: sampled live from the EUW Challenger ladder.
// We pull recent ranked games from a random sample of Challenger players and
// average every ADC performance found in them — a real "what good looks like"
// profile to compare the user against. Cached to disk; rebuild on demand.
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as riot from "./riot.js";

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data", "benchmark-challenger.json");
const TARGET_MATCHES = 30;

let job = { running: false, done: 0, total: TARGET_MATCHES, error: null };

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

function adcRows(match) {
  const info = match.info;
  const minutes = info.gameDuration / 60;
  const rows = [];
  for (const p of info.participants) {
    if (p.teamPosition !== "BOTTOM") continue;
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
  job = { running: true, done: 0, total: TARGET_MATCHES, error: null };
  try {
    const league = await riot.getChallengerLeague();
    const sample = league.entries.sort(() => Math.random() - 0.5).slice(0, 10);

    const matchIds = new Set();
    for (const entry of sample) {
      if (matchIds.size >= TARGET_MATCHES) break;
      try {
        const ids = await riot.getMatchIds(entry.puuid, { count: 5, queue: 420 });
        ids.forEach((id) => matchIds.add(id));
      } catch {}
    }

    const rows = [];
    let done = 0;
    for (const id of [...matchIds].slice(0, TARGET_MATCHES)) {
      try {
        const match = await riot.getMatchUncached(id);
        if ((match.info?.gameDuration ?? 0) >= 300) rows.push(...adcRows(match));
      } catch {}
      job.done = ++done;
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
