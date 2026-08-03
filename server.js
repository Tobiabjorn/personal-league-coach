import "dotenv/config";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as riot from "./src/riot.js";
import { summarizeMatch, aggregate } from "./src/stats.js";
import { hasAnthropicKey, streamCoaching } from "./src/coach.js";

const app = express();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
app.use(express.static(path.join(__dirname, "public")));
app.use(express.json());

const QUEUE_NAMES = { 420: "Ranked Solo/Duo", 440: "Ranked Flex" };

function sendError(res, err) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  res.status(status).json({ error: err.message });
}

app.get("/api/config", (req, res) => {
  res.json({
    riotKeySet: riot.hasKey(),
    anthropicKeySet: hasAnthropicKey(),
    riotId: riot.riotId(),
  });
});

app.get("/api/summoner", async (req, res) => {
  try {
    const account = await riot.getAccount();
    const entries = await riot.getLeagueEntries(account.puuid);
    res.json({ account, entries });
  } catch (err) {
    sendError(res, err);
  }
});

// Fetches (or serves from cache) the last N ranked games with derived stats.
// First cold fetch is throttled to respect dev-key rate limits, so it can take
// ~1 minute for 20 games; after that everything but new games is instant.
app.get("/api/matches", async (req, res) => {
  try {
    const count = Math.min(Number(req.query.count) || 20, 40);
    const queue = Number(req.query.queue) || 420;
    const account = await riot.getAccount();
    const ids = await riot.getMatchIds(account.puuid, { count, queue });

    const games = [];
    for (const id of ids) {
      const match = await riot.getMatch(id);
      let timeline = null;
      try {
        timeline = await riot.getTimeline(id);
      } catch {
        // Timeline is enrichment only — a failed fetch shouldn't sink the game.
      }
      const summary = summarizeMatch(match, timeline, account.puuid);
      if (summary) games.push(summary);
    }

    res.json({
      queue: QUEUE_NAMES[queue] ?? `Queue ${queue}`,
      games,
      aggregates: aggregate(games),
    });
  } catch (err) {
    sendError(res, err);
  }
});

app.get("/api/live", async (req, res) => {
  try {
    const account = await riot.getAccount();
    const game = await riot.getActiveGame(account.puuid);
    res.json({ inGame: Boolean(game), game });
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
    const account = await riot.getAccount();
    const entries = await riot.getLeagueEntries(account.puuid);
    const count = Math.min(Number(req.body?.count) || 20, 40);
    const ids = await riot.getMatchIds(account.puuid, { count, queue: 420 });

    const games = [];
    for (const id of ids) {
      const match = await riot.getMatch(id);
      let timeline = null;
      try {
        timeline = await riot.getTimeline(id);
      } catch {}
      const summary = summarizeMatch(match, timeline, account.puuid);
      if (summary) games.push(summary);
    }

    const solo = entries.find((e) => e.queueType === "RANKED_SOLO_5x5");
    const rank = solo
      ? {
          tier: solo.tier,
          division: solo.rank,
          lp: solo.leaguePoints,
          wins: solo.wins,
          losses: solo.losses,
        }
      : null;

    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.flushHeaders();

    const final = await streamCoaching(
      { rank, aggregates: aggregate(games), games },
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

const port = process.env.PORT || 3131;
app.listen(port, () => {
  console.log(`LoL Coach running at http://localhost:${port}`);
  if (!riot.hasKey()) {
    console.log("⚠  RIOT_API_KEY not set — the dashboard will show setup instructions.");
  }
});
