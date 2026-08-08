# LoL Coach

Personal League of Legends coaching dashboard for **Våd langefinger #EUW**. Pulls ranked match
history from the Riot API, computes the stats that matter (CS/min, kill participation, vision,
death timing, lane diffs), and uses Claude to generate concrete coaching advice.

## Setup

1. **Riot API key** — log in at [developer.riotgames.com](https://developer.riotgames.com).
   The *Development API Key* works immediately but expires every 24 hours; registering a
   *Personal API Key* product gets you one that never expires (approval takes a day or two).
   Either way the rate limits are the same — 20 requests/second, 100 requests/2 minutes — which
   is why the client throttles itself to one request per 1.3s.
2. **Anthropic API key** — from [platform.claude.com](https://platform.claude.com), for the
   AI Coach tab. The dashboard works without it; only the coach tab needs it.
3. Configure and run:

```
copy .env.example .env
:: paste your keys into .env
npm install
npm run icon
npm run install-shortcut
```

That puts a **LoL Coach** icon on your Desktop and in the Start Menu. Double-click it — the app
opens in its own window and starts the server itself; there's nothing else to run.

Prefer the browser? `npm start` then open http://localhost:3131. `npm run app` launches the
desktop window without creating shortcuts.

> If `npm install` finishes but `node_modules/electron/dist` is missing, the binary download was
> skipped — run `node node_modules/electron/install.js` to fetch it.

## What it shows

- **Overview** — winrate, streak, CS/min vs. benchmark, KP%, vision/min, death-timing histogram,
  champion pool table.
- **Matches** — per-game breakdown incl. lane CS diff at 14 min (from match timelines).
- **Coach Focus** — Claude sets 2–3 measurable goals (e.g. "≤1 death before min 12") with a
  baseline; every game you play afterward is scored against them so improvement is visible.
- **Progression** — last-10 vs previous-10 trend chips, plus an LP-over-time chart built from
  rank snapshots taken whenever the dashboard is opened (Riot offers no rank history API).
- **Live** — during loading screen: everyone's champion and solo-queue rank (Spectator-v5),
  plus your historical record against each enemy pick.
- **AI Coach** — Claude (Opus 5) reads your last 20 ranked games and streams back a focused
  coaching report: biggest issue, findings grounded in your numbers, drills for the week, and
  champion pool advice.

## Notes

- Finished matches are cached in `data/` forever, so only new games cost API requests. A cold
  first load fetches ~40 rate-limited requests and takes about a minute; after that it's instant.
- Riot dev keys are limited to 100 requests / 2 min — the client throttles itself under that.
