// Riot API client: throttled requests + permanent disk cache for immutable data
// (finished matches and timelines never change, so they are cached forever).
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "data");

const cfg = {
  key: () => process.env.RIOT_API_KEY,
  platform: () => process.env.RIOT_PLATFORM || "euw1",
  region: () => process.env.RIOT_REGION || "europe",
  gameName: () => process.env.RIOT_GAME_NAME || "",
  tagLine: () => process.env.RIOT_TAG_LINE || "",
};

// --- throttle queue -------------------------------------------------------
// Dev keys allow 20 req/1s and 100 req/2min. A fixed spacing of 1300ms keeps
// us safely under the 100/2min window even on cold fetches; 429s are retried
// after the Retry-After the API sends.
const MIN_SPACING_MS = 1300;
let queue = Promise.resolve();
let lastRequestAt = 0;

function throttled(fn) {
  const run = queue.then(async () => {
    const wait = lastRequestAt + MIN_SPACING_MS - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastRequestAt = Date.now();
    return fn();
  });
  // keep the chain alive even if a request fails
  queue = run.catch(() => {});
  return run;
}

class RiotError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function riotFetch(url, attempt = 0) {
  return throttled(async () => {
    const res = await fetch(url, { headers: { "X-Riot-Token": cfg.key() } });
    if (res.status === 429 && attempt < 3) {
      const retryAfter = Number(res.headers.get("retry-after") || 10);
      await new Promise((r) => setTimeout(r, (retryAfter + 1) * 1000));
      return riotFetch(url, attempt + 1);
    }
    if (!res.ok) {
      const hint =
        res.status === 401 || res.status === 403
          ? "Riot API key is missing, invalid, or expired (dev keys last 24h). Get a fresh one at developer.riotgames.com and update .env."
          : `Riot API returned ${res.status} for ${url.replace(cfg.key() ?? "", "")}`;
      throw new RiotError(res.status, hint);
    }
    return res.json();
  });
}

const platformUrl = (p) => `https://${cfg.platform()}.api.riotgames.com${p}`;
const regionUrl = (p) => `https://${cfg.region()}.api.riotgames.com${p}`;

// --- disk cache -----------------------------------------------------------
async function readCache(file) {
  try {
    return JSON.parse(await fs.readFile(path.join(DATA_DIR, file), "utf8"));
  } catch {
    return null;
  }
}

async function writeCache(file, value) {
  const full = path.join(DATA_DIR, file);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, JSON.stringify(value));
}

// --- API surface ----------------------------------------------------------
export function hasKey() {
  return Boolean(cfg.key());
}

export function riotId() {
  return { gameName: cfg.gameName(), tagLine: cfg.tagLine() };
}

export async function getAccount() {
  const cached = await readCache("account.json");
  if (cached?.gameName?.toLowerCase() === cfg.gameName().toLowerCase()) return cached;
  const account = await riotFetch(
    regionUrl(
      `/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(cfg.gameName())}/${encodeURIComponent(cfg.tagLine())}`
    )
  );
  await writeCache("account.json", account);
  return account;
}

export async function getLeagueEntries(puuid) {
  // Rank changes constantly — never cached.
  return riotFetch(platformUrl(`/lol/league/v4/entries/by-puuid/${puuid}`));
}

export async function getMatchIds(puuid, { start = 0, count = 20, queue = 420 } = {}) {
  const params = new URLSearchParams({ start: String(start), count: String(count) });
  if (queue) params.set("queue", String(queue));
  return riotFetch(
    regionUrl(`/lol/match/v5/matches/by-puuid/${puuid}/ids?${params}`)
  );
}

// Cache-only accessors: never hit the network. Used for history-wide stats
// so a page load can't accidentally trigger hundreds of rate-limited fetches.
export async function getCachedMatch(matchId) {
  return readCache(`matches/${matchId}.json`);
}

export async function getCachedTimeline(matchId) {
  return readCache(`timelines/${matchId}.json`);
}

export async function listCachedMatchIds() {
  try {
    const files = await fs.readdir(path.join(DATA_DIR, "matches"));
    return files.filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
  } catch {
    return [];
  }
}

export async function getMatch(matchId) {
  const cached = await readCache(`matches/${matchId}.json`);
  if (cached) return cached;
  const match = await riotFetch(regionUrl(`/lol/match/v5/matches/${matchId}`));
  await writeCache(`matches/${matchId}.json`, match);
  return match;
}

export async function getTimeline(matchId) {
  const cached = await readCache(`timelines/${matchId}.json`);
  if (cached) return cached;
  const timeline = await riotFetch(
    regionUrl(`/lol/match/v5/matches/${matchId}/timeline`)
  );
  await writeCache(`timelines/${matchId}.json`, timeline);
  return timeline;
}

export async function getTopMastery(puuid, count = 3) {
  return riotFetch(
    platformUrl(`/lol/champion-mastery/v4/champion-masteries/by-puuid/${puuid}/top?count=${count}`)
  );
}

export async function getChallengerLeague() {
  return riotFetch(platformUrl("/lol/league/v4/challengerleagues/by-queue/RANKED_SOLO_5x5"));
}

// Used for benchmark sampling — other players' games, deliberately NOT
// written to the match cache so they never mix into the user's history.
export async function getMatchUncached(matchId) {
  return riotFetch(regionUrl(`/lol/match/v5/matches/${matchId}`));
}

export async function getActiveGame(puuid) {
  try {
    return await riotFetch(
      platformUrl(`/lol/spectator/v5/active-games/by-summoner/${puuid}`)
    );
  } catch (err) {
    if (err.status === 404) return null; // not in game
    throw err;
  }
}
