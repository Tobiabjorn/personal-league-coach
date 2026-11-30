# LoL Coach

Personal League of Legends coaching dashboard for **Våd langefinger #EUW**. Pulls ranked match
history from the Riot API, computes the stats that matter for the role you're playing (CS/min,
kill participation, vision, death timing, lane diffs), and uses Claude to generate concrete
coaching advice. Nothing about you is hard-coded: rank, rank trajectory and main role are read
from live data, so the coaching follows you as you climb or swap role.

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

- **Overview** — one role at a time (a switch appears when you've played more than one; it
  defaults to your most-played). Winrate, streak, KP%, vision/min, death-timing histogram, and
  the stat that defines the role — CS/min for laners, control wards for supports — each next to
  the Challenger average for that role. The skill radar scores you against a benchmark sampled
  from live Challenger games, per role.
- **Matches** — per-game breakdown incl. lane CS diff at 14 min (from match timelines).
- **Coach Focus** — Claude sets 2–3 measurable goals (e.g. "≤1 death before min 12") with a
  baseline; every game you play afterward in that role is scored against them so improvement is
  visible. Off-role games don't count against a goal.
- **Progression** — last-10 vs previous-10 trend chips, plus an LP-over-time chart built from
  rank snapshots taken whenever the dashboard is opened (Riot offers no rank history API).
- **Live** — during loading screen: everyone's champion and solo-queue rank (Spectator-v5),
  plus your historical record against each enemy pick.
- **AI Coach** — Claude (Opus 5.5) reads your last 30 ranked games and streams back a focused
  coaching report for your main role: biggest issue, findings grounded in your numbers, drills
  for the week, and champion pool advice. Below it, a chat that can look up your games,
  matchups, death positions and goals.

## Notes

- Finished matches are cached in `data/` forever, so only new games cost API requests. A cold
  first load fetches ~40 rate-limited requests and takes about a minute; after that it's instant.
- Riot dev keys are limited to 100 requests / 2 min — the client throttles itself under that.
- After a long break, hit **Backfill** on the Champions tab to pull the games you played in
  between (matchups, bans and the heatmap read the whole cache), and **Resample** on the skill
  profile — the Challenger benchmark is a snapshot of one patch.
- The player is identified by the PUUID on each participant row, falling back to the Riot ID.
  Don't use the position in `metadata.participants`: from patch 16.23 it no longer matches
  the order of `info.participants`.
