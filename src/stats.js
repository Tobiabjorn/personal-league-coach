// Stats engine: turns raw Match-v5 + timeline payloads into per-game derived
// stats and cross-game aggregates a coach can act on.

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

function timelineFacts(timeline, participantId) {
  if (!timeline) return {};
  const frames = timeline.info?.frames ?? [];
  const frameAt = (minute) => frames[minute]?.participantFrames?.[participantId];

  const cs = (f) => (f ? (f.minionsKilled ?? 0) + (f.jungleMinionsKilled ?? 0) : null);
  const f10 = frameAt(10);
  const f14 = frameAt(14);

  const deaths = [];
  for (const frame of frames) {
    for (const ev of frame.events ?? []) {
      if (ev.type === "CHAMPION_KILL" && ev.victimId === participantId) {
        deaths.push(Math.round(ev.timestamp / 60000)); // minute of death
      }
    }
  }

  return {
    csAt10: cs(f10),
    csAt14: cs(f14),
    goldAt10: f10?.totalGold ?? null,
    goldAt14: f14?.totalGold ?? null,
    deathMinutes: deaths,
  };
}

export function summarizeMatch(match, timeline, puuid) {
  const info = match.info;
  const idx = match.metadata.participants.indexOf(puuid);
  const me = info.participants[idx];
  if (!me) return null;
  const participantId = idx + 1;

  const minutes = info.gameDuration / 60;
  const team = info.participants.filter((p) => p.teamId === me.teamId);
  const teamKills = team.reduce((s, p) => s + p.kills, 0);
  const teamDamage = team.reduce((s, p) => s + p.totalDamageDealtToChampions, 0);

  // Lane opponent: same position on the enemy team.
  const opponent = info.participants.find(
    (p) => p.teamId !== me.teamId && p.teamPosition === me.teamPosition && me.teamPosition
  );

  const tl = timelineFacts(timeline, participantId);
  let laneDiff = {};
  if (opponent && timeline) {
    const opTl = timelineFacts(timeline, match.metadata.participants.indexOf(opponent.puuid) + 1);
    laneDiff = {
      csDiffAt10: tl.csAt10 != null && opTl.csAt10 != null ? tl.csAt10 - opTl.csAt10 : null,
      csDiffAt14: tl.csAt14 != null && opTl.csAt14 != null ? tl.csAt14 - opTl.csAt14 : null,
      goldDiffAt10: tl.goldAt10 != null && opTl.goldAt10 != null ? tl.goldAt10 - opTl.goldAt10 : null,
      goldDiffAt14: tl.goldAt14 != null && opTl.goldAt14 != null ? tl.goldAt14 - opTl.goldAt14 : null,
    };
  }

  const cs = me.totalMinionsKilled + me.neutralMinionsKilled;

  return {
    matchId: match.metadata.matchId,
    endedAt: info.gameEndTimestamp,
    queueId: info.queueId,
    minutes: round(minutes),
    win: me.win,
    champion: me.championName,
    role: me.teamPosition || "UNKNOWN",
    kills: me.kills,
    deaths: me.deaths,
    assists: me.assists,
    kda: round(me.deaths === 0 ? me.kills + me.assists : (me.kills + me.assists) / me.deaths, 2),
    cs,
    csPerMin: round(cs / minutes),
    goldPerMin: round(me.goldEarned / minutes, 0),
    damage: me.totalDamageDealtToChampions,
    damagePerMin: round(me.totalDamageDealtToChampions / minutes, 0),
    damageShare: teamDamage ? round((me.totalDamageDealtToChampions / teamDamage) * 100, 0) : null,
    killParticipation: teamKills ? round(((me.kills + me.assists) / teamKills) * 100, 0) : null,
    visionScore: me.visionScore,
    visionPerMin: round(me.visionScore / minutes, 2),
    wardsPlaced: me.wardsPlaced,
    controlWards: me.visionWardsBoughtInGame,
    opponentChampion: opponent?.championName ?? null,
    ...tl,
    ...laneDiff,
  };
}

export function aggregate(games) {
  if (!games.length) return null;
  const wins = games.filter((g) => g.win).length;
  const avg = (fn) => round(games.reduce((s, g) => s + (fn(g) ?? 0), 0) / games.length, 2);

  const byChampion = {};
  for (const g of games) {
    (byChampion[g.champion] ??= []).push(g);
  }
  const champions = Object.entries(byChampion)
    .map(([champion, list]) => ({
      champion,
      games: list.length,
      winrate: round((list.filter((g) => g.win).length / list.length) * 100, 0),
      kda: round(list.reduce((s, g) => s + g.kda, 0) / list.length, 2),
      csPerMin: round(list.reduce((s, g) => s + g.csPerMin, 0) / list.length, 1),
    }))
    .sort((a, b) => b.games - a.games);

  // Death timing histogram in 5-minute buckets.
  const deathBuckets = {};
  for (const g of games) {
    for (const minute of g.deathMinutes ?? []) {
      const bucket = Math.min(Math.floor(minute / 5) * 5, 40);
      deathBuckets[bucket] = (deathBuckets[bucket] ?? 0) + 1;
    }
  }

  // Current streak (games are newest-first).
  let streak = 0;
  for (const g of games) {
    if (g.win === games[0].win) streak += 1;
    else break;
  }

  return {
    games: games.length,
    wins,
    losses: games.length - wins,
    winrate: round((wins / games.length) * 100, 0),
    streak: { type: games[0].win ? "W" : "L", length: streak },
    avgKda: avg((g) => g.kda),
    avgDeaths: avg((g) => g.deaths),
    avgCsPerMin: avg((g) => g.csPerMin),
    avgGoldPerMin: avg((g) => g.goldPerMin),
    avgKillParticipation: avg((g) => g.killParticipation),
    avgVisionPerMin: avg((g) => g.visionPerMin),
    avgDamageShare: avg((g) => g.damageShare),
    avgCsDiffAt14: avg((g) => g.csDiffAt14),
    avgGoldDiffAt14: avg((g) => g.goldDiffAt14),
    deathBuckets,
    champions,
    recentForm: games.slice(0, 10).map((g) => (g.win ? "W" : "L")),
  };
}
