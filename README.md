# LoL Coach

Personal League of Legends coaching dashboard for **Våd langefinger #EUW**. Pulls ranked match
history from the Riot API, computes the stats that matter (CS/min, kill participation, vision,
death timing, lane diffs), and uses Claude to generate concrete coaching advice.

## Setup

1. **Riot API key** — log in at [developer.riotgames.com](https://developer.riotgames.com) with
   your Riot account and copy the *Development API Key*. It expires every 24 hours; regenerate
   and update `.env` when it does. (For a permanent key, register a *Personal API Key* product
   on the same site — approval usually takes a day or two.)
2. **Anthropic API key** — from [platform.claude.com](https://platform.claude.com), for the
   AI Coach tab. The dashboard works without it; only the coach tab needs it.
3. Configure and run:

```
copy .env.example .env
:: paste your keys into .env
npm install
npm start
```

Open http://localhost:3131.

## What it shows

- **Overview** — winrate, streak, CS/min vs. benchmark, KP%, vision/min, death-timing histogram,
  champion pool table.
- **Matches** — per-game breakdown incl. lane CS diff at 14 min (from match timelines).
- **AI Coach** — Claude (Opus 5) reads your last 20 ranked games and streams back a focused
  coaching report: biggest issue, findings grounded in your numbers, drills for the week, and
  champion pool advice.

## Notes

- Finished matches are cached in `data/` forever, so only new games cost API requests. A cold
  first load fetches ~40 rate-limited requests and takes about a minute; after that it's instant.
- Riot dev keys are limited to 100 requests / 2 min — the client throttles itself under that.
