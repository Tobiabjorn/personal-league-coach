// Stats engine: turns raw Match-v5 + timeline payloads into per-game derived
// stats and cross-game aggregates a coach can act on.

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

// Locates the player in match.info.participants.
//
// Look the PUUID up on the participant rows themselves — NOT by its position in
// match.metadata.participants. The two arrays used to share an order, but from
// patch 16.23 (November 2026) metadata.participants is ordered independently,
// so a positional lookup silently picks a different player.
//
// Riot also encrypts PUUIDs per API key, so games cached under a previous key
// hold PUUIDs that no longer match. Fall back to the Riot ID, which is stable
// across key changes — that keeps the whole match cache usable after a key swap.
export function findParticipantIndex(match, puuid, riotId) {
  const participants = match.info?.participants ?? [];
  const byPuuid = participants.findIndex((p) => p.puuid === puuid);
  if (byPuuid >= 0) return byPuuid;
  if (!riotId?.gameName) return -1;
  const name = riotId.gameName.toLowerCase();
  const tag = (riotId.tagLine ?? "").toLowerCase();
  return participants.findIndex(
    (p) =>
      (p.riotIdGameName ?? "").toLowerCase() === name &&
      (!tag || (p.riotIdTagline ?? "").toLowerCase() === tag)
  );
}

// Timeline frames and events are keyed by participantId. It has always been
// index + 1, but read it off the row so that never becomes an assumption.
export function participantIdOf(match, index) {
  return match.info?.participants?.[index]?.participantId ?? index + 1;
}

// Remakes (and anything else that ended before the 5-minute mark) carry no
// signal and drag every average toward zero.
export function isRemake(match) {
  return (match.info?.gameDuration ?? 0) < 300;
}

export const ROLE_LABELS = {
  TOP: "top",
  JUNGLE: "jungle",
  MIDDLE: "mid",
  BOTTOM: "ADC",
  UTILITY: "support",
};

// How the given games split across roles, most-played first.
export function roleBreakdown(games) {
  const counts = {};
  for (const g of games) {
    if (!g.role || g.role === "UNKNOWN") continue;
    const row = (counts[g.role] ??= { role: g.role, label: ROLE_LABELS[g.role] ?? g.role, games: 0, wins: 0 });
    row.games += 1;
    if (g.win) row.wins += 1;
  }
  return Object.values(counts)
    .map((r) => ({ ...r, winrate: round((r.wins / r.games) * 100, 0) }))
    .sort((a, b) => b.games - a.games);
}

export function primaryRole(games) {
  return roleBreakdown(games)[0]?.role ?? null;
}

// Measurable per-game metrics a focus goal can target. `better` states which
// direction is an improvement; `extract` pulls the value out of a game summary.
export const METRICS = {
  csPerMin: { label: "CS / min", unit: "", better: "higher", extract: (g) => g.csPerMin },
  killParticipation: { label: "Kill participation", unit: "%", better: "higher", extract: (g) => g.killParticipation },
  visionPerMin: { label: "Vision / min", unit: "", better: "higher", extract: (g) => g.visionPerMin },
  damageShare: { label: "Damage share", unit: "%", better: "higher", extract: (g) => g.damageShare },
  deaths: { label: "Deaths", unit: "", better: "lower", extract: (g) => g.deaths },
  deathsBefore8: {
    label: "Deaths before min 8", unit: "", better: "lower",
    extract: (g) => (g.deathMinutes ?? []).filter((m) => m < 8).length,
  },
  deathsBefore12: {
    label: "Deaths before min 12", unit: "", better: "lower",
    extract: (g) => (g.deathMinutes ?? []).filter((m) => m < 12).length,
  },
  deathsBefore15: {
    label: "Deaths before min 15", unit: "", better: "lower",
    extract: (g) => (g.deathMinutes ?? []).filter((m) => m < 15).length,
  },
  deathsAfter25: {
    label: "Deaths after min 25", unit: "", better: "lower",
    extract: (g) => (g.deathMinutes ?? []).filter((m) => m >= 25).length,
  },
  goldPerMin: { label: "Gold / min", unit: "", better: "higher", extract: (g) => g.goldPerMin },
  damagePerMin: { label: "Damage / min", unit: "", better: "higher", extract: (g) => g.damagePerMin },
  soloKills: { label: "Solo kills", unit: "", better: "higher", extract: (g) => g.soloKills },
  csAt14: { label: "CS at 14 min", unit: "", better: "higher", extract: (g) => g.csAt14 },
  csDiffAt14: { label: "CS diff @14", unit: "", better: "higher", extract: (g) => g.csDiffAt14 },
  goldDiffAt14: { label: "Gold diff @14", unit: "", better: "higher", extract: (g) => g.goldDiffAt14 },
  controlWards: { label: "Control wards bought", unit: "", better: "higher", extract: (g) => g.controlWards },
  wardsPlaced: { label: "Wards placed", unit: "", better: "higher", extract: (g) => g.wardsPlaced },
  wardsKilled: { label: "Wards cleared", unit: "", better: "higher", extract: (g) => g.wardsKilled },
  kda: { label: "KDA", unit: "", better: "higher", extract: (g) => g.kda },
};

export function metricAverage(metric, games) {
  const values = games.map((g) => METRICS[metric]?.extract(g)).filter((v) => v != null);
  if (!values.length) return null;
  return round(values.reduce((s, v) => s + v, 0) / values.length, 2);
}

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

export function summarizeMatch(match, timeline, puuid, riotId) {
  const info = match.info;
  const idx = findParticipantIndex(match, puuid, riotId);
  const me = info.participants[idx];
  if (!me) return null;
  const participantId = participantIdOf(match, idx);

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
    const opTl = timelineFacts(timeline, participantIdOf(match, info.participants.indexOf(opponent)));
    laneDiff = {
      csDiffAt10: tl.csAt10 != null && opTl.csAt10 != null ? tl.csAt10 - opTl.csAt10 : null,
      csDiffAt14: tl.csAt14 != null && opTl.csAt14 != null ? tl.csAt14 - opTl.csAt14 : null,
      goldDiffAt10: tl.goldAt10 != null && opTl.goldAt10 != null ? tl.goldAt10 - opTl.goldAt10 : null,
      goldDiffAt14: tl.goldAt14 != null && opTl.goldAt14 != null ? tl.goldAt14 - opTl.goldAt14 : null,
    };
  }

  const cs = me.totalMinionsKilled + me.neutralMinionsKilled;

  const PING_FIELDS = [
    "allInPings", "assistMePings", "baitPings", "basicPings", "commandPings",
    "dangerPings", "enemyMissingPings", "enemyVisionPings", "getBackPings",
    "holdPings", "needVisionPings", "onMyWayPings", "pushPings", "visionClearedPings",
  ];
  const pings = PING_FIELDS.reduce((s, f) => s + (me[f] ?? 0), 0);

  return {
    soloKills: me.challenges?.soloKills ?? 0,
    skillshotsDodged: me.challenges?.skillshotsDodged ?? null,
    damageTakenShare: me.challenges?.damageTakenOnTeamPercentage != null
      ? round(me.challenges.damageTakenOnTeamPercentage * 100, 0)
      : null,
    pings,
    enemyChampions: info.participants.filter((p) => p.teamId !== me.teamId).map((p) => p.championName),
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
    wardsKilled: me.wardsKilled ?? null,
    controlWards: me.visionWardsBoughtInGame,
    opponentChampion: opponent?.championName ?? null,
    ...tl,
    ...laneDiff,
  };
}

// Per-lane-opponent record: how you fare when champion X is your direct
// lane opponent. The basis for ban priorities and pick-phase warnings.
export function laneMatchups(games) {
  const byOpponent = {};
  for (const g of games) {
    if (g.opponentChampion) (byOpponent[g.opponentChampion] ??= []).push(g);
  }
  return Object.entries(byOpponent)
    .map(([champion, list]) => {
      const wins = list.filter((g) => g.win).length;
      const csDiffs = list.map((g) => g.csDiffAt14).filter((v) => v != null);
      const goldDiffs = list.map((g) => g.goldDiffAt14).filter((v) => v != null);
      const avg = (arr) => (arr.length ? round(arr.reduce((s, v) => s + v, 0) / arr.length, 0) : null);
      const roleCounts = {};
      for (const g of list) roleCounts[g.role] = (roleCounts[g.role] ?? 0) + 1;
      const role = Object.entries(roleCounts).sort((a, b) => b[1] - a[1])[0][0];
      return {
        champion,
        role, // the role YOU played when facing them (mid games mix in mid matchups)
        games: list.length,
        wins,
        losses: list.length - wins,
        winrate: round((wins / list.length) * 100, 0),
        avgCsDiffAt14: avg(csDiffs),
        avgGoldDiffAt14: avg(goldDiffs),
      };
    })
    .sort((a, b) => b.games - a.games);
}

// Champions you demonstrably struggle against, ranked. Requires a minimum
// sample so a single bad game doesn't dictate bans.
export function banPriorities(games, minGames = 2) {
  return laneMatchups(games)
    .filter((m) => m.games >= minGames && m.winrate <= 50)
    .map((m) => ({
      ...m,
      score: round(m.losses - m.wins + Math.max(0, -(m.avgGoldDiffAt14 ?? 0)) / 400, 1),
    }))
    .sort((a, b) => b.score - a.score);
}

export function aggregate(games) {
  if (!games.length) return null;
  const wins = games.filter((g) => g.win).length;
  // Games missing a value (no timeline, no team kills) are left out of that
  // average rather than counted as zero.
  const avg = (fn) => {
    const values = games.map(fn).filter((v) => v != null);
    return values.length ? round(values.reduce((s, v) => s + v, 0) / values.length, 2) : null;
  };

  const byChampion = {};
  for (const g of games) {
    (byChampion[g.champion] ??= []).push(g);
  }
  const champions = Object.entries(byChampion)
    .map(([champion, list]) => ({
      champion,
      role: primaryRole(list),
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
    avgControlWards: avg((g) => g.controlWards),
    avgDamageShare: avg((g) => g.damageShare),
    avgCsDiffAt14: avg((g) => g.csDiffAt14),
    avgGoldDiffAt14: avg((g) => g.goldDiffAt14),
    deathBuckets,
    champions,
    roles: roleBreakdown(games),
    primaryRole: primaryRole(games),
    recentForm: games.slice(0, 10).map((g) => (g.win ? "W" : "L")),
  };
}

// One aggregate per role played, keyed by role. Averages only mean something
// within a role — a support's 1 CS/min and an ADC's 8 don't average to anything.
export function aggregateByRole(games) {
  const out = {};
  for (const { role } of roleBreakdown(games)) {
    out[role] = aggregate(games.filter((g) => g.role === role));
  }
  return out;
}
