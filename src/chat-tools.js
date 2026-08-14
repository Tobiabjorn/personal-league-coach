// Tools the chat coach can call to look up the player's own data. Definitions
// and handlers live together so they can't drift apart.
import { laneMatchups, banPriorities, aggregate, METRICS, metricAverage } from "./stats.js";
import { positionalEvents } from "./heatmap.js";
import { buildGameReport } from "./postgame.js";

export const TOOL_DEFS = [
  {
    name: "list_games",
    description:
      "List the player's ranked games with headline stats (champion, opponent, result, KDA, CS/min, KP, damage share, vision). With no filter it returns the most recent games; with a champion or opponent filter it searches the ENTIRE cached history (200+ games), so use a filter to find older games against a specific champion.",
    input_schema: {
      type: "object",
      properties: {
        count: { type: "integer", description: "Max games to return, newest first (default 10, cap 30)." },
        champion: { type: "string", description: "Only games the player played on this champion." },
        opponent: { type: "string", description: "Only games where this champion was their direct lane opponent." },
      },
    },
  },
  {
    name: "get_game_detail",
    description:
      "Full detail for one game: minute-by-minute CS and gold vs the lane opponent, every death with its minute, map zone and killer, kills, objectives and both scoreboards. Use when asked what happened in a specific game.",
    input_schema: {
      type: "object",
      properties: {
        matchId: { type: "string", description: "Match id from list_games." },
        index: { type: "integer", description: "Alternatively 0 for the most recent game, 1 for the one before, etc." },
      },
    },
  },
  {
    name: "get_matchup",
    description:
      "The player's record against a specific champion as their direct lane opponent: games, wins, losses, winrate and average CS/gold difference at 14 minutes. Omit champion to get the full table plus ban priorities.",
    input_schema: {
      type: "object",
      properties: { champion: { type: "string", description: "Champion name, e.g. Draven." } },
    },
  },
  {
    name: "get_position_stats",
    description:
      "Where the player dies or gets kills on the map, aggregated across all cached games and broken down by zone (lanes, river, each jungle quadrant, bases). Optionally restrict to a time window. Use for positioning questions.",
    input_schema: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["death", "kill"] },
        fromMinute: { type: "integer" },
        toMinute: { type: "integer" },
      },
      required: ["type"],
    },
  },
  {
    name: "get_metric_history",
    description:
      "Per-game values for one tracked metric across recent games, plus the average. Use to answer whether something is improving.",
    input_schema: {
      type: "object",
      properties: {
        metric: { type: "string", enum: Object.keys(METRICS) },
        count: { type: "integer", description: "How many games, newest first (max 40)." },
      },
      required: ["metric"],
    },
  },
  {
    name: "get_benchmark_and_goals",
    description:
      "The Challenger ADC benchmark the player is measured against, plus their current focus goals and how they're tracking against them.",
    input_schema: { type: "object", properties: {} },
  },
];

/**
 * Builds the tool handler. `deps` supplies the data access so this module stays
 * free of transport and caching concerns.
 */
export function makeToolRunner({ loadGames, loadCachedGames, riot, account, riotId, benchmark, focusProgress }) {
  return async function runTool(name, input = {}) {
    switch (name) {
      case "list_games": {
        const eq = (a, b) => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
        // A filtered search spans the whole cached history; an unfiltered one
        // only needs the recent slice.
        const pool = input.champion || input.opponent
          ? await loadCachedGames()
          : (await loadGames(Math.min(input.count ?? 10, 30))).games;
        const filtered = pool
          .filter((g) => (!input.champion || eq(g.champion, input.champion)))
          .filter((g) => (!input.opponent || eq(g.opponentChampion, input.opponent)))
          .slice(0, Math.min(input.count ?? 10, 30));
        return filtered.map((g) => ({
          matchId: g.matchId,
          champion: g.champion,
          opponent: g.opponentChampion,
          win: g.win,
          minutes: g.minutes,
          kda: `${g.kills}/${g.deaths}/${g.assists}`,
          kdaRatio: g.kda,
          csPerMin: g.csPerMin,
          killParticipation: g.killParticipation,
          damageShare: g.damageShare,
          visionPerMin: g.visionPerMin,
          csDiffAt14: g.csDiffAt14,
          goldDiffAt14: g.goldDiffAt14,
          daysAgo: Math.floor((Date.now() - g.endedAt) / 86400000),
        }));
      }

      case "get_game_detail": {
        let matchId = input.matchId;
        if (!matchId) {
          const ids = await riot.getMatchIds(account.puuid, {
            count: Math.max(1, (input.index ?? 0) + 1),
            queue: 420,
          });
          matchId = ids[input.index ?? 0];
        }
        if (!matchId) return { error: "No such game." };
        const match = await riot.getMatch(matchId);
        let timeline = null;
        try {
          timeline = await riot.getTimeline(matchId);
        } catch {}
        return buildGameReport(match, timeline, account.puuid, riotId) ?? { error: "Couldn't build report." };
      }

      case "get_matchup": {
        const games = await loadCachedGames();
        const all = laneMatchups(games);
        if (!input.champion) {
          return { gamesAnalysed: games.length, matchups: all, banPriorities: banPriorities(games, 3) };
        }
        const found = all.find((m) => m.champion.toLowerCase() === input.champion.toLowerCase());
        return found ?? { champion: input.champion, games: 0, note: "Never faced them in lane in the cached history." };
      }

      case "get_position_stats": {
        const games = await loadCachedGames();
        const ids = await riot.listCachedMatchIds();
        const events = [];
        for (const id of ids) {
          const match = await riot.getCachedMatch(id);
          if (!match || match.info?.queueId !== 420) continue;
          const timeline = await riot.getCachedTimeline(id);
          if (!timeline) continue;
          events.push(...positionalEvents(match, timeline, account.puuid, riotId));
        }
        const from = input.fromMinute ?? 0;
        const to = input.toMinute ?? 999;
        const picked = events.filter((e) => e.type === input.type && e.minute >= from && e.minute < to);
        const byZone = {};
        for (const e of picked) byZone[e.zone] = (byZone[e.zone] ?? 0) + 1;
        return {
          gamesAnalysed: games.length,
          type: input.type,
          window: `${from}-${to === 999 ? "end" : to} min`,
          total: picked.length,
          byZone: Object.entries(byZone)
            .sort((a, b) => b[1] - a[1])
            .map(([zone, count]) => ({ zone, count, pct: Math.round((count / (picked.length || 1)) * 100) })),
        };
      }

      case "get_metric_history": {
        const { games } = await loadGames(Math.min(input.count ?? 20, 40));
        const meta = METRICS[input.metric];
        if (!meta) return { error: `Unknown metric ${input.metric}` };
        return {
          metric: input.metric,
          label: meta.label,
          betterWhen: meta.better,
          average: metricAverage(input.metric, games),
          perGame: games.map((g) => ({
            champion: g.champion,
            win: g.win,
            value: meta.extract(g),
            daysAgo: Math.floor((Date.now() - g.endedAt) / 86400000),
          })),
        };
      }

      case "get_benchmark_and_goals": {
        const { games } = await loadGames(20);
        return {
          yourAverages: aggregate(games),
          challengerAdcBenchmark: (await benchmark())?.metrics ?? null,
          focusGoals: await focusProgress(),
        };
      }

      default:
        return { error: `Unknown tool ${name}` };
    }
  };
}
