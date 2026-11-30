// Who the coach is talking to, derived from live data instead of written into
// the prompts: current rank, where the rank has come from, and which role the
// player is actually queueing. Everything the prompts used to hard-code.
import { roleBreakdown, ROLE_LABELS } from "./stats.js";

const TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND", "MASTER", "GRANDMASTER", "CHALLENGER"];
const DIVS = { IV: 0, III: 1, II: 2, I: 3 };

const title = (s) => s.charAt(0) + s.slice(1).toLowerCase();
const absLp = (s) => TIERS.indexOf(s.tier) * 400 + (DIVS[s.division] ?? 0) * 100 + s.lp;
const isApex = (tier) => TIERS.indexOf(tier) >= TIERS.indexOf("MASTER");

export function formatRank(r) {
  if (!r) return "Unranked";
  return `${title(r.tier)}${isApex(r.tier) ? "" : ` ${r.division}`} ${r.lp} LP`;
}

// Normalises a League-v4 entry to the shape the rank history stores.
export function rankFromEntry(entry) {
  if (!entry) return null;
  return {
    tier: entry.tier,
    division: entry.rank,
    lp: entry.leaguePoints,
    wins: entry.wins,
    losses: entry.losses,
  };
}

const day = (ts) => new Date(ts).toISOString().slice(0, 10);

/**
 * `rank` is the current solo-queue rank (or null to fall back to the newest
 * snapshot), `rankHistory` the app's own snapshots, `games` recent summaries.
 */
export function buildProfile({ rank = null, rankHistory = [], games = [] }) {
  const current = rank ?? rankHistory[rankHistory.length - 1] ?? null;
  const roles = roleBreakdown(games);
  const mainRole = roles[0]?.role ?? null;

  const lines = [];
  if (current) {
    const record = current.wins != null ? ` (${current.wins}W–${current.losses}L this season)` : "";
    lines.push(`Current solo-queue rank: ${formatRank(current)}${record}.`);
  } else {
    lines.push("Current solo-queue rank: unknown.");
  }

  // Trajectory: the earliest snapshot, the peak, and now — enough to tell a
  // climb from a slide without replaying every snapshot.
  if (rankHistory.length > 1) {
    const first = rankHistory[0];
    const peak = rankHistory.reduce((best, s) => (absLp(s) > absLp(best) ? s : best), first);
    const parts = [`${formatRank(first)} on ${day(first.at)}`];
    if (peak !== first && current && absLp(peak) > absLp(current)) {
      parts.push(`peak ${formatRank(peak)} on ${day(peak.at)}`);
    }
    if (current) parts.push(`${formatRank(current)} now`);
    lines.push(`Rank trajectory from the app's snapshots: ${parts.join(" → ")}.`);
  }

  if (roles.length) {
    const split = roles.map((r) => `${r.label} ${r.games} (${r.winrate}% WR)`).join(", ");
    lines.push(
      `Roles in their last ${games.length} ranked games: ${split}. ` +
        `Their main role right now is ${ROLE_LABELS[mainRole] ?? mainRole} — coach that role first and judge every ` +
        `stat against what that role should produce.`
    );
  }

  return { rank: current, rankText: formatRank(current), mainRole, roles, text: lines.join("\n") };
}
