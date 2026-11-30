// Builds a rich single-game report: the lane curve minute by minute, every
// death with position and killer, kills, and objective timings. This is the
// payload the post-game coach reasons over.
import { summarizeMatch, findParticipantIndex, participantIdOf } from "./stats.js";
import { normalizePoint, zoneOf } from "./heatmap.js";

const round = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

export function buildGameReport(match, timeline, puuid, riotId) {
  const summary = summarizeMatch(match, timeline, puuid, riotId);
  if (!summary) return null;

  const info = match.info;
  const idx = findParticipantIndex(match, puuid, riotId);
  const me = info.participants[idx];
  const participantId = participantIdOf(match, idx);
  const teamId = me.teamId;

  // participantId -> champion name, for naming killers and victims
  const nameOf = {};
  info.participants.forEach((p, i) => (nameOf[participantIdOf(match, i)] = p.championName));

  const opponent = info.participants.find(
    (p) => p.teamId !== teamId && p.teamPosition === me.teamPosition && me.teamPosition
  );
  const oppId = opponent ? participantIdOf(match, info.participants.indexOf(opponent)) : null;

  const frames = timeline?.info?.frames ?? [];

  // Lane curve: CS and gold for you vs your lane opponent, per minute.
  const laneCurve = [];
  frames.forEach((frame, minute) => {
    if (minute > 25) return;
    const mine = frame.participantFrames?.[participantId];
    if (!mine) return;
    const cs = (mine.minionsKilled ?? 0) + (mine.jungleMinionsKilled ?? 0);
    const point = { minute, cs, gold: mine.totalGold, level: mine.level };
    if (oppId) {
      const theirs = frame.participantFrames?.[oppId];
      if (theirs) {
        const oppCs = (theirs.minionsKilled ?? 0) + (theirs.jungleMinionsKilled ?? 0);
        point.csDiff = cs - oppCs;
        point.goldDiff = mine.totalGold - theirs.totalGold;
      }
    }
    laneCurve.push(point);
  });

  const deaths = [];
  const kills = [];
  const objectives = [];
  for (const frame of frames) {
    for (const ev of frame.events ?? []) {
      const minute = round(ev.timestamp / 60000, 1);
      if (ev.type === "CHAMPION_KILL") {
        const pos = ev.position ? normalizePoint(ev.position.x, ev.position.y, teamId) : null;
        const zone = pos ? zoneOf(pos.x, pos.y) : null;
        if (ev.victimId === participantId) {
          deaths.push({
            minute,
            zone,
            killer: nameOf[ev.killerId] ?? "unknown",
            assistedBy: (ev.assistingParticipantIds ?? []).map((id) => nameOf[id]).filter(Boolean),
            bounty: ev.bounty ?? null,
          });
        } else if (ev.killerId === participantId) {
          kills.push({ minute, zone, victim: nameOf[ev.victimId] ?? "unknown" });
        }
      } else if (ev.type === "ELITE_MONSTER_KILL") {
        objectives.push({
          minute,
          monster: ev.monsterType === "DRAGON" ? ev.monsterSubType ?? "DRAGON" : ev.monsterType,
          byYourTeam: ev.killerTeamId === teamId,
        });
      } else if (ev.type === "BUILDING_KILL") {
        objectives.push({
          minute,
          monster: `${ev.buildingType === "TOWER_BUILDING" ? ev.towerType ?? "TOWER" : ev.buildingType} (${ev.laneType ?? "?"})`,
          byYourTeam: ev.killerTeamId !== teamId ? false : true,
        });
      }
    }
  }

  // Team context so the coach can tell "you lost the game" from "your team did".
  const team = info.participants.filter((p) => p.teamId === teamId);
  const enemies = info.participants.filter((p) => p.teamId !== teamId);
  const scoreboard = (list) =>
    list.map((p) => ({
      champion: p.championName,
      role: p.teamPosition,
      kda: `${p.kills}/${p.deaths}/${p.assists}`,
      cs: p.totalMinionsKilled + p.neutralMinionsKilled,
      damage: p.totalDamageDealtToChampions,
      isYou: p === me,
    }));

  return {
    ...summary,
    laneOpponent: opponent?.championName ?? null,
    laneCurve,
    deaths,
    kills,
    objectives: objectives.slice(0, 40),
    yourTeam: scoreboard(team),
    enemyTeam: scoreboard(enemies),
    challenges: {
      soloKills: me.challenges?.soloKills ?? null,
      skillshotsDodged: me.challenges?.skillshotsDodged ?? null,
      damageTakenShare: me.challenges?.damageTakenOnTeamPercentage != null
        ? round(me.challenges.damageTakenOnTeamPercentage * 100, 0)
        : null,
      turretPlatesTaken: me.challenges?.turretPlatesTaken ?? null,
      dragonTakedowns: me.challenges?.dragonTakedowns ?? null,
      teamBaronKills: me.challenges?.teamBaronKills ?? null,
      laneMinionsFirst10: me.challenges?.laneMinionsFirst10Minutes ?? null,
    },
  };
}
