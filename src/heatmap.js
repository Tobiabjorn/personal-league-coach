// Positional analysis from match timelines: where you die and where you get
// kills. Coordinates are normalized so you are ALWAYS bottom-left (blue side)
// — otherwise red-side games mirror the map and smear the pattern.
import { findParticipantIndex, participantIdOf } from "./stats.js";

const MAP_MAX = 14820;

export function normalizePoint(x, y, teamId) {
  // teamId 200 = red side. Reflect across the river (anti-)diagonal rather than
  // rotating 180°: reflection puts the player's base bottom-left AND keeps lane
  // identity intact. A 180° rotation would map physical bot lane (bottom-right)
  // onto top lane, which mislabels every red-side bot-lane event.
  return teamId === 200 ? { x: MAP_MAX - y, y: MAP_MAX - x } : { x, y };
}

// Rough zone classification on normalized coords (you = bottom-left).
export function zoneOf(x, y) {
  const nx = x / MAP_MAX;
  const ny = y / MAP_MAX;

  if (nx < 0.15 && ny < 0.15) return "Your base";
  if (nx > 0.85 && ny > 0.85) return "Enemy base";

  const midDist = Math.abs(nx - ny) / Math.SQRT2;
  if (midDist < 0.06) return "Mid lane";

  if (nx < 0.12 || ny > 0.88) return "Top lane";
  if (ny < 0.12 || nx > 0.88) return "Bot lane";

  const riverDist = Math.abs(nx + ny - 1) / Math.SQRT2;
  if (riverDist < 0.07) return "River";

  const enemyHalf = nx + ny > 1;
  const topSide = ny > nx;
  return `${enemyHalf ? "Enemy" : "Your"} ${topSide ? "top-side" : "bot-side"} jungle`;
}

// Pulls every kill/death involving the user out of one match's timeline.
export function positionalEvents(match, timeline, puuid, riotId) {
  if (!timeline) return [];
  const idx = findParticipantIndex(match, puuid, riotId);
  if (idx < 0) return [];
  const participantId = participantIdOf(match, idx);
  const me = match.info.participants[idx];
  const teamId = me?.teamId;
  const champion = me?.championName;
  const win = me?.win;

  const events = [];
  for (const frame of timeline.info?.frames ?? []) {
    for (const ev of frame.events ?? []) {
      if (ev.type !== "CHAMPION_KILL" || !ev.position) continue;
      const isDeath = ev.victimId === participantId;
      const isKill = ev.killerId === participantId;
      if (!isDeath && !isKill) continue;
      const { x, y } = normalizePoint(ev.position.x, ev.position.y, teamId);
      events.push({
        type: isDeath ? "death" : "kill",
        x,
        y,
        minute: Math.round(ev.timestamp / 60000),
        zone: zoneOf(x, y),
        champion,
        win,
      });
    }
  }
  return events;
}
