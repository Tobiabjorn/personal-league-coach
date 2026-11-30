// override:true so this project's .env always wins over machine- or user-level
// environment variables. Without it a stale ANTHROPIC_API_KEY or RIOT_API_KEY
// set in Windows silently shadows the file and the app fails with a confusing
// 401 while the key in .env is perfectly valid.
import dotenv from "dotenv";
dotenv.config({ override: true });

import express from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as riot from "./src/riot.js";
import {
  summarizeMatch, aggregate, aggregateByRole, primaryRole, isRemake, laneMatchups, banPriorities,
} from "./src/stats.js";
import { buildProfile, rankFromEntry } from "./src/profile.js";
import { getChampSelect } from "./src/lcu.js";
import {
  hasAnthropicKey, streamCoaching, streamPickAdvice, streamPostGame, streamChat,
} from "./src/coach.js";
import { buildGameReport } from "./src/postgame.js";
import {
  loadFocus, clearFocus, generateFocus, computeProgress, extractFocusFromReport,
} from "./src/focus.js";
import {
  saveReport, latestReport, reportForMatch, loadChat, saveChat, clearChat,
} from "./src/reports.js";
import { TOOL_DEFS, makeToolRunner } from "./src/chat-tools.js";
import { loadBenchmark, buildBenchmark, benchmarkJob, benchmarkMetrics } from "./src/benchmark.js";
import { positionalEvents } from "./src/heatmap.js";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

const QUEUE_NAMES = { 420: "Ranked Solo/Duo", 440: "Ranked Flex" };

// Shared loader: last N ranked games with derived stats (cache-backed).
async function loadGames(count, queue = 420) {
  const account = await riot.getAccount();
  const ids = await riot.getMatchIds(account.puuid, { count, queue });
  const games = [];
  for (const id of ids) {
    const match = await riot.getMatch(id);
    if (isRemake(match)) continue;
    let timeline = null;
    try {
      timeline = await riot.getTimeline(id);
    } catch {
      // Timeline is enrichment only — a failed fetch shouldn't sink the game.
    }
    const summary = summarizeMatch(match, timeline, account.puuid, riot.riotId());
    if (summary) games.push(summary);
  }
  return { account, games };
}

async function readRankHistory() {
  try {
    return JSON.parse(await fs.readFile(RANK_FILE, "utf8"));
  } catch {
    return [];
  }
}

// Who the coach is talking to: rank, rank trajectory and current main role.
// Pass a live League-v4 entry when one is at hand; otherwise the newest rank
// snapshot stands in, which saves a rate-limited request.
async function playerProfile(games, soloEntry = null) {
  return buildProfile({
    rank: rankFromEntry(soloEntry),
    rankHistory: await readRankHistory(),
    games,
  });
}

function sendError(res, err) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  let message = err.message;
  // Riot errors already carry a helpful message; an unlabelled 401 is Anthropic.
  if (status === 401 && !/riot/i.test(message)) {
    message =
      "Anthropic rejected the API key. Check ANTHROPIC_API_KEY in .env — note that a key set " +
      "in your Windows environment variables can shadow the file if the app wasn't restarted.";
  } else if (status === 429) {
    message = "Rate limited. Wait a moment and try again.";
  }
  res.status(status).json({ error: message });
}

app.get("/api/config", (req, res) => {
  res.json({
    riotKeySet: riot.hasKey(),
    anthropicKeySet: hasAnthropicKey(),
    riotId: riot.riotId(),
  });
});

// Riot exposes no rank history, so we build our own: every time rank is
// fetched and has changed, append a snapshot to data/rank-history.json.
const RANK_FILE = path.join(__dirname, "data", "rank-history.json");
async function snapshotRank(entries) {
  const solo = entries.find((e) => e.queueType === "RANKED_SOLO_5x5");
  if (!solo) return;
  let history = [];
  try {
    history = JSON.parse(await fs.readFile(RANK_FILE, "utf8"));
  } catch {}
  const last = history[history.length - 1];
  const current = {
    at: Date.now(),
    tier: solo.tier,
    division: solo.rank,
    lp: solo.leaguePoints,
    wins: solo.wins,
    losses: solo.losses,
  };
  if (last && last.tier === current.tier && last.division === current.division && last.lp === current.lp) {
    return;
  }
  history.push(current);
  await fs.mkdir(path.dirname(RANK_FILE), { recursive: true });
  await fs.writeFile(RANK_FILE, JSON.stringify(history, null, 2));
}

app.get("/api/summoner", async (req, res) => {
  try {
    const account = await riot.getAccount();
    const entries = await riot.getLeagueEntries(account.puuid);
    await snapshotRank(entries);
    res.json({ account, entries });
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/rank-history", async (req, res) => {
  res.json({ history: await readRankHistory() });
});

// Fetches (or serves from cache) the last N ranked games with derived stats.
// First cold fetch is throttled to respect dev-key rate limits, so it can take
// ~1 minute for 20 games; after that everything but new games is instant.
app.get("/api/matches", async (req, res) => {
  try {
    const count = Math.min(Number(req.query.count) || 20, 60);
    const queue = Number(req.query.queue) || 420;
    const { games } = await loadGames(count, queue);

    res.json({
      queue: QUEUE_NAMES[queue] ?? `Queue ${queue}`,
      games,
      aggregates: aggregate(games),
      // Averages only mean something within a role, so the dashboard shows
      // one role at a time and defaults to the most-played one.
      aggregatesByRole: aggregateByRole(games),
      primaryRole: primaryRole(games),
    });
  } catch (err) {
    sendError(res, err);
  }
});

// Live game via Spectator-v5. With ?scout=1 each player's solo-queue rank is
// looked up too (10 throttled requests ≈ 15s — fine during loading screen).
app.get("/api/live", async (req, res) => {
  try {
    const account = await riot.getAccount();
    const game = await riot.getActiveGame(account.puuid);
    if (!game) return res.json({ inGame: false });

    let participants = game.participants ?? [];
    if (req.query.scout) {
      participants = await Promise.all(
        participants.map(async (p) => {
          try {
            const entries = await riot.getLeagueEntries(p.puuid);
            const solo = entries.find((e) => e.queueType === "RANKED_SOLO_5x5");
            return { ...p, solo: solo ?? null };
          } catch {
            return { ...p, solo: null };
          }
        })
      );
    }
    res.json({
      inGame: true,
      gameLength: game.gameLength,
      queueId: game.gameQueueConfigId,
      me: account.puuid,
      participants,
    });
  } catch (err) {
    sendError(res, err);
  }
});

// Streams coaching advice as Server-Sent Events.
app.post("/api/coach", async (req, res) => {
  if (!hasAnthropicKey()) {
    return res.status(400).json({ error: "ANTHROPIC_API_KEY is not set in .env" });
  }
  try {
    const count = Math.min(Number(req.body?.count) || 20, 40);
    const { account, games } = await loadGames(count);
    const entries = await riot.getLeagueEntries(account.puuid);

    const solo = entries.find((e) => e.queueType === "RANKED_SOLO_5x5");
    const rank = rankFromEntry(solo);
    const profile = await playerProfile(games, solo);
    const benchmark = await loadBenchmark();
    const byRole = aggregateByRole(games);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.flushHeaders();

    let full = "";
    const final = await streamCoaching(
      {
        profile,
        aggregates: aggregate(games),
        aggregatesByRole: byRole,
        games,
        benchmark: Object.fromEntries(
          Object.keys(byRole).map((role) => [role, benchmarkMetrics(benchmark, role)])
        ),
      },
      (delta) => {
        full += delta;
        res.write(`data: ${JSON.stringify({ text: delta })}\n\n`);
      }
    );

    if (final.stop_reason === "refusal") {
      res.write(`data: ${JSON.stringify({ error: "The model declined this request." })}\n\n`);
    } else {
      const saved = await saveReport({ kind: "season", text: full, meta: { rank } });
      res.write(`data: ${JSON.stringify({ saved: { createdAt: saved.createdAt } })}\n\n`);
      // Turn the report's action items into goals the Focus panel scores
      // automatically, so nothing has to be tracked by hand.
      try {
        const doc = await extractFocusFromReport(full, games);
        if (doc) {
          res.write(
            `data: ${JSON.stringify({ focus: computeProgress(doc, games) })}\n\n`
          );
        }
      } catch (err) {
        res.write(`data: ${JSON.stringify({ note: `Couldn't auto-track goals: ${err.message}` })}\n\n`);
      }
    }
    res.write("data: [DONE]\n\n");
    res.end();
  } catch (err) {
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
      res.end();
    } else {
      sendError(res, err);
    }
  }
});

// Every cached ranked game, summarized — no network calls, so history-wide
// stats stay instant no matter how much has been backfilled.
async function loadCachedGames() {
  const account = await riot.getAccount();
  const ids = await riot.listCachedMatchIds();
  const games = [];
  for (const id of ids) {
    const match = await riot.getCachedMatch(id);
    if (!match || match.info?.queueId !== 420) continue;
    if (isRemake(match)) continue;
    const timeline = await riot.getCachedTimeline(id);
    const summary = summarizeMatch(match, timeline, account.puuid, riot.riotId());
    if (summary) games.push(summary);
  }
  return games.sort((a, b) => b.endedAt - a.endedAt);
}

// Lane matchup records + ban priorities from the full cached history.
app.get("/api/matchups", async (req, res) => {
  try {
    const games = await loadCachedGames();
    res.json({
      gamesUsed: games.length,
      matchups: laneMatchups(games),
      banSuggestions: banPriorities(games, 3),
    });
  } catch (err) {
    sendError(res, err);
  }
});

// Backfill: page through match history (Riot stores games back to mid-2021)
// and cache match + timeline for each. Runs in the background; poll GET for
// progress. A dev key sustains ~45 games/min, so 200 games ≈ 9 minutes.
let backfill = { running: false, done: 0, total: 0, error: null, finishedAt: null };

app.get("/api/backfill", (req, res) => res.json(backfill));

app.post("/api/backfill", async (req, res) => {
  if (backfill.running) return res.json(backfill);
  const total = Math.min(Number(req.body?.count) || 200, 500);
  backfill = { running: true, done: 0, total, error: null, finishedAt: null };
  res.json(backfill);

  try {
    const account = await riot.getAccount();
    let done = 0;
    for (let start = 0; start < total; start += 100) {
      const ids = await riot.getMatchIds(account.puuid, {
        start,
        count: Math.min(100, total - start),
        queue: 420,
      });
      if (!ids.length) break; // reached the end of stored history
      for (const id of ids) {
        await riot.getMatch(id);
        try {
          await riot.getTimeline(id);
        } catch {}
        backfill.done = ++done;
      }
      if (ids.length < 100) break;
    }
  } catch (err) {
    backfill.error = err.message;
  } finally {
    backfill.running = false;
    backfill.finishedAt = Date.now();
  }
});

// Champ select state from the local League client (LCU). Local-only, read-only.
app.get("/api/champselect", async (req, res) => {
  try {
    res.json(await getChampSelect());
  } catch (err) {
    sendError(res, err);
  }
});

// Streams a quick Claude draft read. The frontend sends the name-resolved
// draft state; we attach the historical context server-side.
app.post("/api/champselect/advice", async (req, res) => {
  if (!hasAnthropicKey()) {
    return res.status(400).json({ error: "ANTHROPIC_API_KEY is not set in .env" });
  }
  try {
    const { games } = await loadGames(40);
    const profile = await playerProfile(games);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.flushHeaders();
    const final = await streamPickAdvice(
      {
        profile,
        draft: req.body?.draft ?? {},
        matchups: laneMatchups(games),
        banSuggestions: banPriorities(games),
        championPool: aggregate(games)?.champions,
      },
      (delta) => res.write(`data: ${JSON.stringify({ text: delta })}\n\n`)
    );
    if (final.stop_reason === "refusal") {
      res.write(`data: ${JSON.stringify({ error: "The model declined this request." })}\n\n`);
    }
    res.write("data: [DONE]\n\n");
    res.end();
  } catch (err) {
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
      res.end();
    } else {
      sendError(res, err);
    }
  }
});

// --- chat with the coach ----------------------------------------------------
// The transcript is stored so a conversation survives closing the app. Only
// user/assistant text is sent to the client; tool exchanges stay server-side.
function visibleTranscript(messages) {
  return messages
    .map((m) => {
      const text = Array.isArray(m.content)
        ? m.content.filter((b) => b.type === "text").map((b) => b.text).join("")
        : m.content;
      return { role: m.role, text: typeof text === "string" ? text : "" };
    })
    .filter((m) => m.text.trim());
}

app.get("/api/chat", async (req, res) => {
  res.json({ messages: visibleTranscript(await loadChat()) });
});

app.delete("/api/chat", async (req, res) => {
  await clearChat();
  res.json({ messages: [] });
});

app.post("/api/chat", async (req, res) => {
  if (!hasAnthropicKey()) {
    return res.status(400).json({ error: "ANTHROPIC_API_KEY is not set in .env" });
  }
  const userMessage = (req.body?.message ?? "").trim();
  if (!userMessage) return res.status(400).json({ error: "Empty message." });

  try {
    const account = await riot.getAccount();
    const history = await loadChat();
    history.push({ role: "user", content: userMessage });

    const { games } = await loadGames(30);
    const entries = await riot.getLeagueEntries(account.puuid);
    const solo = entries.find((e) => e.queueType === "RANKED_SOLO_5x5");
    const profile = await playerProfile(games, solo);
    const agg = aggregate(games);
    const focusDoc = await loadFocus();
    const headline = (a) => ({
      games: a.games,
      winrate: a.winrate,
      csPerMin: a.avgCsPerMin,
      kda: a.avgKda,
      killParticipation: a.avgKillParticipation,
      damageShare: a.avgDamageShare,
      visionPerMin: a.avgVisionPerMin,
      controlWards: a.avgControlWards,
      deaths: a.avgDeaths,
    });
    const contextSummary = JSON.stringify(
      {
        recentGames: games.length,
        recentWinrate: agg?.winrate,
        byRole: Object.fromEntries(
          Object.entries(aggregateByRole(games)).map(([role, a]) => [role, headline(a)])
        ),
        championPool: agg?.champions?.slice(0, 8),
        activeGoals: focusDoc?.focuses?.map((f) => `${f.label} (${f.metric} ${f.direction} ${f.target})`),
        activeGoalsApplyToRole: focusDoc?.role ?? "any",
      },
      null,
      1
    );

    const runTool = makeToolRunner({
      loadGames,
      loadCachedGames,
      riot,
      account,
      riotId: riot.riotId(),
      benchmark: loadBenchmark,
      focusProgress: async () => computeProgress(await loadFocus(), games),
    });

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.flushHeaders();

    const { messages, refused } = await streamChat(
      { history, contextSummary, profile, tools: TOOL_DEFS, runTool },
      (delta) => res.write(`data: ${JSON.stringify({ text: delta })}\n\n`),
      (name) => res.write(`data: ${JSON.stringify({ tool: name })}\n\n`)
    );

    if (refused) {
      res.write(`data: ${JSON.stringify({ error: "The model declined this request." })}\n\n`);
    } else {
      await saveChat(messages);
    }
    res.write("data: [DONE]\n\n");
    res.end();
  } catch (err) {
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
      res.end();
    } else {
      sendError(res, err);
    }
  }
});

// Saved reports — served on load so nothing regenerates just because the app
// was reopened.
app.get("/api/reports/season", async (req, res) => {
  res.json({ report: await latestReport("season") });
});

app.get("/api/reports/match/:matchId", async (req, res) => {
  res.json({ report: await reportForMatch(req.params.matchId) });
});

// Post-game review of a single match (defaults to the most recent ranked game).
app.post("/api/postgame", async (req, res) => {
  if (!hasAnthropicKey()) {
    return res.status(400).json({ error: "ANTHROPIC_API_KEY is not set in .env" });
  }
  try {
    const account = await riot.getAccount();
    let matchId = req.body?.matchId;
    if (!matchId) {
      [matchId] = await riot.getMatchIds(account.puuid, { count: 1, queue: 420 });
    }
    if (!matchId) return res.status(404).json({ error: "No ranked games found." });

    const match = await riot.getMatch(matchId);
    let timeline = null;
    try {
      timeline = await riot.getTimeline(matchId);
    } catch {}
    const report = buildGameReport(match, timeline, account.puuid, riot.riotId());
    if (!report) return res.status(404).json({ error: "Couldn't build a report for that match." });

    // Compare the game to recent games in the same role, never to a mix.
    const { games } = await loadGames(40);
    const roleGames = games.filter((g) => g.role === report.role && g.matchId !== matchId);
    const focusDoc = await loadFocus();
    const profile = await playerProfile(games);

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.flushHeaders();
    res.write(`data: ${JSON.stringify({ meta: { matchId, champion: report.champion, win: report.win } })}\n\n`);

    let full = "";
    const final = await streamPostGame(
      {
        profile,
        report,
        roleAverages: aggregate(roleGames),
        benchmark: benchmarkMetrics(await loadBenchmark(), report.role),
        focus: focusDoc,
      },
      (delta) => {
        full += delta;
        res.write(`data: ${JSON.stringify({ text: delta })}\n\n`);
      }
    );
    if (final.stop_reason === "refusal") {
      res.write(`data: ${JSON.stringify({ error: "The model declined this request." })}\n\n`);
    } else {
      await saveReport({
        kind: "postgame",
        matchId,
        text: full,
        meta: { champion: report.champion, win: report.win },
      });
    }
    res.write("data: [DONE]\n\n");
    res.end();
  } catch (err) {
    if (res.headersSent) {
      res.write(`data: ${JSON.stringify({ error: err.message })}\n\n`);
      res.end();
    } else {
      sendError(res, err);
    }
  }
});

// Map heatmap: every kill/death position across cached games, normalized so
// the user is always blue side. Cache-only, so it's instant.
app.get("/api/heatmap", async (req, res) => {
  try {
    const account = await riot.getAccount();
    const ids = await riot.listCachedMatchIds();
    const events = [];
    let games = 0;
    for (const id of ids) {
      const match = await riot.getCachedMatch(id);
      if (!match || match.info?.queueId !== 420) continue;
      if (isRemake(match)) continue;
      const timeline = await riot.getCachedTimeline(id);
      if (!timeline) continue;
      games += 1;
      events.push(...positionalEvents(match, timeline, account.puuid, riot.riotId()));
    }
    res.json({ games, events });
  } catch (err) {
    sendError(res, err);
  }
});

// Challenger benchmark per role — sampled from live Challenger games on demand.
app.get("/api/benchmark", async (req, res) => {
  res.json({ benchmark: await loadBenchmark(), job: benchmarkJob() });
});

app.post("/api/benchmark/build", (req, res) => {
  res.json(benchmarkJob().running ? benchmarkJob() : { ...benchmarkJob(), running: true });
  buildBenchmark(); // fire and forget; poll GET /api/benchmark for progress
});

// Coach Focus: measurable goals + progress on games played since they were set.
app.get("/api/focus", async (req, res) => {
  try {
    const doc = await loadFocus();
    if (!doc) return res.json({ focus: null });
    const { games } = await loadGames(40);
    res.json({ focus: computeProgress(doc, games) });
  } catch (err) {
    sendError(res, err);
  }
});

app.post("/api/focus/generate", async (req, res) => {
  if (!hasAnthropicKey()) {
    return res.status(400).json({ error: "ANTHROPIC_API_KEY is not set in .env" });
  }
  try {
    const { account, games } = await loadGames(40);
    const entries = await riot.getLeagueEntries(account.puuid);
    const solo = entries.find((e) => e.queueType === "RANKED_SOLO_5x5");
    const role = primaryRole(games);
    const doc = await generateFocus({
      profile: await playerProfile(games, solo),
      roleAggregates: aggregateByRole(games)[role] ?? null,
      benchmark: benchmarkMetrics(await loadBenchmark(), role),
      games,
    });
    res.json({ focus: computeProgress(doc, games) });
  } catch (err) {
    sendError(res, err);
  }
});

app.delete("/api/focus", async (req, res) => {
  await clearFocus();
  res.json({ focus: null });
});

const port = process.env.PORT || 3131;
app.listen(port, () => {
  console.log(`LoL Coach running at http://localhost:${port}`);
  if (!riot.hasKey()) {
    console.log("⚠  RIOT_API_KEY not set — the dashboard will show setup instructions.");
  }
});
