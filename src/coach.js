// AI coach: sends computed stats + recent games to Claude and streams advice back.
//
// Nothing about the player is written into these prompts. Rank, rank history
// and role come from the live profile (src/profile.js) and are appended to the
// system prompt, so the coaching keeps up as the player climbs or swaps role.
import { claude, request, hasAnthropicKey } from "./claude.js";

export { hasAnthropicKey };

const ROLE_GUIDE = `Judge every number by the role it was played in:
- ADC, mid, top: farming (CS/min, CS and gold diff at 10/14), damage share and death timing carry the most weight.
- Support: CS, gold and CS diffs mean nothing — ignore them. What matters is deaths and when they happen, kill
  participation, vision score and control wards, and whether the lane and the map were set up for the carries.
- Jungle: kill participation, objective control, deaths before the first objectives, and early pathing.
When a Challenger benchmark for their role is included, measure against it and against the step between their rank
and the next one — not against generic "good player" numbers.`;

const withProfile = (prompt, profile) =>
  profile?.text ? `${prompt}\n\nWho you are coaching (live data, trust this over anything else):\n${profile.text}` : prompt;

const SEASON_PROMPT = `You are a challenger-level League of Legends coach. Your job is to find the 2–3 highest-impact things
holding this player back from their next rank and give concrete, trainable fixes.

You receive their ranked stats as JSON: rank info, per-game numbers (role, CS/min, KDA, kill participation,
vision/min, control wards, damage share, lane diffs at 10/14 min, death timing by minute), aggregates over all
games, and aggregates split per role.

${ROLE_GUIDE}

Ground every claim in the numbers you were given — cite the actual values, and use the per-role aggregates rather
than the mixed ones whenever they played more than one role. Look for patterns: death timing clusters (deaths
spiking at 20–30 min usually mean mid-game positioning or overextension), champion pool discipline (winrate on
comfort picks vs. off-picks), lane-phase deficits vs. game-long stats. Coach their main role; mention an off-role
only if it has five or more games and something worth saying.

Structure the response in Markdown:
1. **Verdict** — two sentences on the single biggest issue.
2. **What the numbers say** — 3–4 findings, each citing specific stats.
3. **Fix this week** — 2–3 concrete drills or in-game rules, each with a measurable per-game target
   (e.g. "zero deaths before minute 8", "kill participation at or above 60%"). The app tracks these
   targets automatically from match data, so state the target plainly and never tell the player to
   log, tally, or track anything by hand — no spreadsheets, no notepads, no counting after games.
4. **Champion pool call** — what to play and what to bench, based on the data.

Be direct, like a good coach: no filler praise, but not harsh either. Keep it focused — the whole
response should be readable in under three minutes.`;

const PICK_PROMPT = `You are a challenger-level League of Legends coach advising a player during champ select. You get the
live draft state (their assigned position, picks and bans so far, champion names already resolved) plus their
historical data: champion pool stats with the role each champion is played in, lane matchup records, and ban
priorities computed from their recent ranked games.

Advise for the position they were assigned in THIS draft, which may not be their main role.

Give a quick, decisive draft read in Markdown, under 150 words:
- **Pick:** which champion from their pool to pick and why (factor in revealed enemy picks, their own team's picks
  and their matchup history; comfort beats theory — lean on the champions their record says they win on).
- **Ban:** if bans aren't done, the one ban to prioritize right now (skip anything already banned/picked).
- **Watch out:** one sentence on the biggest threat the enemy picks reveal so far.
Small samples are hints, not laws — say so when a record is only 1–2 games. No filler.`;

const POSTGAME_PROMPT = `You are a challenger-level League of Legends coach reviewing ONE ranked game. You get the full game
report: the role they played, the minute-by-minute lane curve vs their direct opponent (CS and gold diff), every
death with its timestamp, map zone, and killer, their kills, objective timings, both scoreboards, their recent
averages in that same role, and a live-sampled Challenger benchmark for that role when one exists.

${ROLE_GUIDE}

Write a post-game review in Markdown, under 400 words, with exactly these four sections:

**Verdict** — one or two sentences: did they play well, and did their play decide the result? Be
honest both ways; a loss with a good individual game and a win with a sloppy one both happen.

**What you did well** — 2–3 things, each backed by a number or a specific moment. Look for real
strengths: a lane lead they built or enabled, a fight they won, an objective they set up, a
recovery after falling behind, or a stat that beat their own average or the Challenger benchmark.
Be specific ("+40 CS on Jhin by 14 min", "35 assists at 68% kill participation", not "good game").
If the game genuinely had little to praise, say so in one line rather than inventing something —
but look properly first.

**What went wrong** — 2–3 specific moments from the data, each with a timestamp. Use the death list
and, for laning roles, the lane curve: e.g. "you died at 11:40 in river to Kayn and the bot lane
gold lead flipped". Name the actual champions and zones.

**Fix next game** — 1–2 concrete, repeatable rules that would have changed those moments. Not "play
safer" — say what to do, when, and where. The app tracks measurable targets automatically, so never
ask the player to log or count anything by hand.

Ground every claim in the numbers provided. If a death cluster shares a zone or a time window, say
so. If their team lost despite a good individual performance, say that plainly rather than inventing
mistakes. Skip praise that isn't earned and skip filler.`;

const CHAT_PROMPT = `You are this player's personal League of Legends coach, talking with them directly. You have their
full ranked history available through tools.

How to work:
- Look things up before answering. If they ask about a champion, a game, a habit, or a stat, call the
  relevant tool rather than guessing or relying on the summary in this prompt. Multiple tools in one
  turn is fine.
- Ground answers in their actual numbers and cite them. "You're 2-6 into Draven with -22 CS at 14"
  beats "Draven is a hard matchup".
- They may play more than one role. Stats only mean something within a role, so filter by role when
  you look things up and say which role a number comes from.
- Be direct and conversational — this is a chat, not a report. Short answers to short questions. No
  headers or bullet lists unless the answer genuinely needs structure.
- Say when the sample is small. Two games is a hint, not a pattern.
- If they ask something the data can't answer (how a champion combo works, what to build), answer
  from League knowledge and say you're doing that rather than implying it came from their stats.
- Never tell them to track anything by hand; the app already scores their goals automatically.

${ROLE_GUIDE}`;

/**
 * Streams a season-level coaching report. Calls onText(delta) for each text
 * chunk and returns the final message once complete.
 */
export async function streamCoaching({ profile, aggregates, aggregatesByRole, games, benchmark }, onText) {
  const payload = {
    rank: profile?.rank ?? null,
    aggregatesAllRoles: aggregates,
    aggregatesByRole,
    // Live-sampled Challenger averages per role, when the user has built them.
    challengerBenchmarkByRole: benchmark ?? null,
    recentGames: games.map((g) => ({
      champion: g.champion,
      role: g.role,
      opponent: g.opponentChampion,
      win: g.win,
      minutes: g.minutes,
      kda: `${g.kills}/${g.deaths}/${g.assists}`,
      csPerMin: g.csPerMin,
      killParticipation: g.killParticipation,
      visionPerMin: g.visionPerMin,
      controlWards: g.controlWards,
      damageShare: g.damageShare,
      csDiffAt10: g.csDiffAt10,
      csDiffAt14: g.csDiffAt14,
      goldDiffAt14: g.goldDiffAt14,
      deathMinutes: g.deathMinutes,
    })),
  };

  const stream = claude().beta.messages.stream(
    request("medium", {
      max_tokens: 32000,
      system: withProfile(SEASON_PROMPT, profile),
      messages: [
        {
          role: "user",
          content: `Here are my ranked stats. Coach me.\n\n${JSON.stringify(payload, null, 2)}`,
        },
      ],
    })
  );
  stream.on("text", (delta) => onText(delta));
  return stream.finalMessage();
}

// Champ select is on a clock, so this one runs at low effort.
export async function streamPickAdvice({ profile, draft, matchups, banSuggestions, championPool }, onText) {
  const stream = claude().beta.messages.stream(
    request("low", {
      max_tokens: 8000,
      system: withProfile(PICK_PROMPT, profile),
      messages: [
        {
          role: "user",
          content: JSON.stringify({ draft, laneMatchups: matchups, banSuggestions, championPool }, null, 2),
        },
      ],
    })
  );
  stream.on("text", (delta) => onText(delta));
  return stream.finalMessage();
}

export async function streamPostGame({ profile, report, roleAverages, benchmark, focus }, onText) {
  const stream = claude().beta.messages.stream(
    request("medium", {
      max_tokens: 16000,
      system: withProfile(POSTGAME_PROMPT, profile),
      messages: [
        {
          role: "user",
          content: JSON.stringify(
            {
              game: report,
              yourRecentAveragesInThisRole: roleAverages ?? null,
              challengerBenchmarkForThisRole: benchmark ?? null,
              activeFocusGoals:
                focus?.focuses?.map((f) => ({
                  label: f.label,
                  metric: f.metric,
                  target: f.target,
                  direction: f.direction,
                  appliesToRole: focus.role ?? "any",
                })) ?? null,
            },
            null,
            2
          ),
        },
      ],
    })
  );
  stream.on("text", (delta) => onText(delta));
  return stream.finalMessage();
}

/**
 * Chat turn with tool use. Streams assistant text via onText, reports tool calls
 * via onTool, and returns the full message list including tool exchanges.
 *
 * The assistant content is passed back untouched between rounds: it carries
 * the thinking blocks the model needs to continue its own tool loop.
 */
export async function streamChat({ history, contextSummary, profile, tools, runTool }, onText, onTool) {
  const client = claude();
  const messages = [...history];
  const system = `${withProfile(CHAT_PROMPT, profile)}\n\nCurrent snapshot (use tools for anything deeper):\n${contextSummary}`;

  for (let round = 0; round < 8; round++) {
    const stream = client.beta.messages.stream(
      request("medium", { max_tokens: 16000, system, tools, messages })
    );
    stream.on("text", (delta) => onText(delta));
    const final = await stream.finalMessage();

    messages.push({ role: "assistant", content: final.content });
    if (final.stop_reason === "refusal") return { messages, refused: true };
    if (final.stop_reason !== "tool_use") return { messages, refused: false };

    const results = [];
    for (const block of final.content) {
      if (block.type !== "tool_use") continue;
      onTool?.(block.name, block.input);
      let payload;
      try {
        payload = await runTool(block.name, block.input);
      } catch (err) {
        payload = { error: err.message };
      }
      results.push({
        type: "tool_result",
        tool_use_id: block.id,
        // keep tool output bounded so a long history can't blow up the context
        content: JSON.stringify(payload ?? null).slice(0, 24000),
      });
    }
    messages.push({ role: "user", content: results });
  }
  return { messages, refused: false };
}
