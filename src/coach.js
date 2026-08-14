// AI coach: sends computed stats + recent games to Claude and streams advice back.
import Anthropic from "@anthropic-ai/sdk";

const SYSTEM_PROMPT = `You are a challenger-level League of Legends coach. The player is an ADC main
on EUW, formerly Diamond (S2022–S2023), currently stuck in Emerald — so the fundamentals are there,
but habits have slipped. Your job is to find the 2–3 highest-impact things holding them back and give
concrete, trainable fixes.

You receive their ranked stats as JSON: rank info, per-game numbers (CS/min, KDA, kill participation,
vision/min, damage share, lane diffs at 10/14 min, death timing by minute), and aggregates.

Ground every claim in the numbers you were given — cite the actual values. Reference benchmarks for
their rank and role where relevant (Emerald ADC: ~7.5+ CS/min is solid, 8.5+ is Diamond-level;
vision/min above ~1.0; kill participation above ~55%). Look for patterns: death timing clusters
(e.g. deaths spiking at 20–30 min usually mean mid-game positioning/overextension problems), champion
pool discipline (winrate on comfort picks vs. off-picks), lane-phase deficits vs. game-long stats.

Structure the response in Markdown:
1. **Verdict** — two sentences on the single biggest issue.
2. **What the numbers say** — 3–4 findings, each citing specific stats.
3. **Fix this week** — 2–3 concrete drills or in-game rules, each with a measurable per-game target
   (e.g. "zero deaths before minute 8", "kill participation at or above 55%"). The app tracks these
   targets automatically from match data, so state the target plainly and never tell the player to
   log, tally, or track anything by hand — no spreadsheets, no notepads, no counting after games.
4. **Champion pool call** — what to play and what to bench, based on the data.

Be direct, like a good coach: no filler praise, but not harsh either. Keep it focused — the whole
response should be readable in under three minutes.`;

export function hasAnthropicKey() {
  return Boolean(process.env.ANTHROPIC_API_KEY);
}

const PICK_PROMPT = `You are a challenger-level League of Legends coach advising an Emerald ADC main
during champ select. You get the live draft state (positions, picks and bans so far, champion names
already resolved) plus their historical data: champion pool stats, lane matchup records, and ban
priorities computed from their recent ranked games.

Give a quick, decisive draft read in Markdown, under 150 words:
- **Pick:** which champion from their pool to pick and why (factor in revealed enemy picks and their
  matchup history; comfort > theory at this elo — their Kai'Sa/Jinx games vastly outperform off-picks).
- **Ban:** if bans aren't done, the one ban to prioritize right now (skip anything already banned/picked).
- **Watch out:** one sentence on the biggest threat the enemy picks reveal so far.
Small samples are hints, not laws — say so when a record is only 1–2 games. No filler.`;

const POSTGAME_PROMPT = `You are a challenger-level League of Legends coach reviewing ONE ranked game for an
Emerald ADC main (formerly Diamond). You get the full game report: the minute-by-minute lane curve vs
their direct opponent (CS and gold diff), every death with its timestamp, map zone, and killer, their
kills, objective timings, both scoreboards, and their season averages plus a live-sampled Challenger
ADC benchmark for context.

Write a post-game review in Markdown, under 400 words, with exactly these four sections:

**Verdict** — one or two sentences: did they play well, and did their play decide the result? Be
honest both ways; a loss with a good individual game and a win with a sloppy one both happen.

**What you did well** — 2–3 things, each backed by a number or a specific moment. Look for real
strengths: a lane lead they built, a fight they won, damage output, an objective they enabled, a
recovery after falling behind, or a stat that beat their own average or the Challenger benchmark.
Be specific ("+40 CS on Jhin by 14 min", not "good farming"). If the game genuinely had little to
praise, say so in one line rather than inventing something — but look properly first.

**What went wrong** — 2–3 specific moments from the data, each with a timestamp. Use the lane curve
and death list: e.g. "you were +12 CS at 10 min, then died at 11:40 in river to Kayn and the gold
lead flipped". Name the actual champions and zones.

**Fix next game** — 1–2 concrete, repeatable rules that would have changed those moments. Not "play
safer" — say what to do, when, and where. The app tracks measurable targets automatically, so never
ask the player to log or count anything by hand.

Ground every claim in the numbers provided. If a death cluster shares a zone or a time window, say
so. If their team lost despite a good individual performance, say that plainly rather than inventing
mistakes. Skip praise that isn't earned and skip filler.`;

export async function streamPostGame({ report, aggregates, benchmark, focus }, onText) {
  const client = new Anthropic();
  const stream = client.beta.messages.stream({
    model: "claude-opus-5",
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: POSTGAME_PROMPT,
    messages: [
      {
        role: "user",
        content: JSON.stringify(
          {
            game: report,
            yourSeasonAverages: aggregates,
            challengerAdcBenchmark: benchmark?.metrics ?? null,
            activeFocusGoals: focus?.focuses?.map((f) => ({
              label: f.label,
              metric: f.metric,
              target: f.target,
              direction: f.direction,
            })) ?? null,
          },
          null,
          2
        ),
      },
    ],
  });
  stream.on("text", (delta) => onText(delta));
  return stream.finalMessage();
}

const CHAT_PROMPT = `You are this player's personal League of Legends coach, talking with them directly.
They are an ADC main on EUW, formerly Diamond, currently climbing through Emerald. You have their
full ranked history available through tools.

How to work:
- Look things up before answering. If they ask about a champion, a game, a habit, or a stat, call the
  relevant tool rather than guessing or relying on the summary in this prompt. Multiple tools in one
  turn is fine.
- Ground answers in their actual numbers and cite them. "You're 2-6 into Draven with -22 CS at 14"
  beats "Draven is a hard matchup".
- Be direct and conversational — this is a chat, not a report. Short answers to short questions. No
  headers or bullet lists unless the answer genuinely needs structure.
- Say when the sample is small. Two games is a hint, not a pattern.
- If they ask something the data can't answer (how a champion combo works, what to build), answer
  from League knowledge and say you're doing that rather than implying it came from their stats.
- Never tell them to track anything by hand; the app already scores their goals automatically.`;

/**
 * Chat turn with tool use. Streams assistant text via onText, reports tool calls
 * via onTool, and returns the full message list including tool exchanges.
 */
export async function streamChat({ history, contextSummary, tools, runTool }, onText, onTool) {
  const client = new Anthropic();
  const messages = [...history];

  for (let round = 0; round < 8; round++) {
    const stream = client.beta.messages.stream({
      model: "claude-opus-5",
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: `${CHAT_PROMPT}\n\nCurrent snapshot (use tools for anything deeper):\n${contextSummary}`,
      tools,
      messages,
    });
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

export async function streamPickAdvice({ draft, matchups, banSuggestions, aggregates }, onText) {
  const client = new Anthropic();
  const stream = client.beta.messages.stream({
    model: "claude-opus-5",
    max_tokens: 2000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: PICK_PROMPT,
    messages: [
      {
        role: "user",
        content: JSON.stringify({ draft, laneMatchups: matchups, banSuggestions, championPool: aggregates?.champions }, null, 2),
      },
    ],
  });
  stream.on("text", (delta) => onText(delta));
  return stream.finalMessage();
}

/**
 * Streams coaching advice. Calls onText(delta) for each text chunk.
 * Returns the final message once complete.
 */
export async function streamCoaching({ rank, aggregates, games, benchmark }, onText) {
  const client = new Anthropic();

  const payload = {
    rank,
    aggregates,
    // Live-sampled Challenger ADC averages, when the user has built them.
    challengerAdcBenchmark: benchmark?.metrics ?? null,
    recentGames: games.map((g) => ({
      champion: g.champion,
      opponent: g.opponentChampion,
      win: g.win,
      minutes: g.minutes,
      kda: `${g.kills}/${g.deaths}/${g.assists}`,
      csPerMin: g.csPerMin,
      killParticipation: g.killParticipation,
      visionPerMin: g.visionPerMin,
      damageShare: g.damageShare,
      csDiffAt10: g.csDiffAt10,
      csDiffAt14: g.csDiffAt14,
      goldDiffAt14: g.goldDiffAt14,
      deathMinutes: g.deathMinutes,
    })),
  };

  // Server-side fallback: if Opus 5's safety classifiers decline (rare but
  // possible), the API transparently retries on Anthropic's recommended
  // fallback model instead of returning an empty response.
  const stream = client.beta.messages.stream({
    model: "claude-opus-5",
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: `Here are my ranked stats. Coach me.\n\n${JSON.stringify(payload, null, 2)}`,
      },
    ],
  });

  stream.on("text", (delta) => onText(delta));
  return stream.finalMessage();
}
