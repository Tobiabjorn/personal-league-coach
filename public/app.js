const $ = (sel) => document.querySelector(sel);

// --- tabs -----------------------------------------------------------------
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
    document.querySelectorAll(".tab-panel").forEach((p) =>
      p.classList.toggle("hidden", p.id !== `tab-${btn.dataset.tab}`)
    );
  });
});

// --- tooltip --------------------------------------------------------------
const tooltip = $("#tooltip");
function attachTooltip(el, html) {
  el.addEventListener("pointerenter", () => {
    tooltip.innerHTML = html;
    tooltip.classList.remove("hidden");
  });
  el.addEventListener("pointermove", (e) => {
    tooltip.style.left = `${Math.min(e.clientX + 14, innerWidth - 260)}px`;
    tooltip.style.top = `${e.clientY + 14}px`;
  });
  el.addEventListener("pointerleave", () => tooltip.classList.add("hidden"));
}

// --- charts (inline SVG) --------------------------------------------------
const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function barChart(container, points, { benchmark, yLabel, tooltipFor }) {
  const W = 480, H = 180, padL = 30, padB = 18, padT = 8;
  const plotW = W - padL - 8, plotH = H - padT - padB;
  const max = Math.max(...points.map((p) => p.value), benchmark ?? 0) * 1.1 || 1;

  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });
  const y = (v) => padT + plotH - (v / max) * plotH;

  // hairline grid at rounded steps
  const step = max > 20 ? 10 : max > 8 ? 5 : 2;
  for (let v = step; v < max; v += step) {
    svg.append(svgEl("line", { x1: padL, x2: W - 8, y1: y(v), y2: y(v), class: "grid-line" }));
    const label = svgEl("text", { x: padL - 6, y: y(v) + 3, "text-anchor": "end", class: "axis-label" });
    label.textContent = v;
    svg.append(label);
  }
  // baseline
  svg.append(svgEl("line", { x1: padL, x2: W - 8, y1: y(0), y2: y(0), stroke: "var(--baseline)", "stroke-width": 1 }));

  const n = points.length;
  const slot = plotW / n;
  const barW = Math.max(4, Math.min(26, slot - 2)); // 2px surface gap between bars
  points.forEach((p, i) => {
    const x = padL + i * slot + (slot - barW) / 2;
    const h = Math.max(2, y(0) - y(p.value));
    const bar = svgEl("rect", {
      x, y: y(0) - h, width: barW, height: h, rx: 3,
      class: `bar${p.loss ? " loss" : ""}`,
    });
    attachTooltip(bar, tooltipFor(p));
    svg.append(bar);
    if (p.label !== undefined && (n <= 12 || i % 2 === 0)) {
      const t = svgEl("text", { x: x + barW / 2, y: H - 4, "text-anchor": "middle", class: "axis-label" });
      t.textContent = p.label;
      svg.append(t);
    }
  });

  if (benchmark) {
    svg.append(svgEl("line", { x1: padL, x2: W - 8, y1: y(benchmark), y2: y(benchmark), class: "benchmark" }));
  }

  container.classList.add("chart");
  container.replaceChildren(svg);
  if (yLabel) svg.setAttribute("aria-label", yLabel);
}

// --- rendering ------------------------------------------------------------
function tile(label, value, sub = "", dir = "") {
  return `<div class="tile"><div class="label">${label}</div><div class="value ${dir}">${value}</div><div class="sub">${sub}</div></div>`;
}

function renderOverview(data, rankText) {
  const a = data.aggregates;
  if (!a) return;

  const form = a.recentForm
    .map((r) => `<span class="${r.toLowerCase()}">${r}</span>`)
    .join("");

  $("#stat-tiles").innerHTML =
    tile("Winrate", `${a.winrate}%`, `${a.wins}W ${a.losses}L · last ${a.games}`, a.winrate >= 50 ? "up" : "down") +
    tile("Streak", `${a.streak.length}${a.streak.type}`, a.streak.type === "W" ? "keep it rolling" : "consider a break", a.streak.type === "W" ? "up" : "down") +
    tile("CS / min", a.avgCsPerMin, "benchmark 7.5+") +
    tile("Kill participation", `${a.avgKillParticipation}%`, "benchmark 55%+") +
    tile("Vision / min", a.avgVisionPerMin, "benchmark 1.0+") +
    tile("Deaths / game", a.avgDeaths, `gold diff @14: ${a.avgGoldDiffAt14 > 0 ? "+" : ""}${a.avgGoldDiffAt14}`) +
    `<div class="tile"><div class="label">Form (recent → old)</div><div class="form-strip" style="margin-top:8px">${form}</div><div class="sub">${rankText}</div></div>`;

  barChart($("#chart-cs"), data.games.map((g, i) => ({
    value: g.csPerMin,
    loss: !g.win,
    label: i === 0 ? "new" : i === data.games.length - 1 ? "old" : "",
    g,
  })), {
    benchmark: 7.5,
    yLabel: "CS per minute per game",
    tooltipFor: (p) =>
      `<b>${p.g.champion} ${p.g.win ? "win" : "loss"} vs ${p.g.opponentChampion ?? "?"}</b>` +
      `${p.g.csPerMin} CS/min · ${p.g.kills}/${p.g.deaths}/${p.g.assists} · ${p.g.minutes} min`,
  });

  const buckets = a.deathBuckets;
  const keys = Object.keys(buckets).map(Number).sort((x, y) => x - y);
  const maxKey = keys.length ? Math.max(...keys) : 0;
  const series = [];
  for (let k = 0; k <= maxKey; k += 5) {
    series.push({ value: buckets[k] ?? 0, label: `${k}–${k + 5}`, bucket: k });
  }
  barChart($("#chart-deaths"), series, {
    yLabel: "Deaths by game minute",
    tooltipFor: (p) => `<b>Minutes ${p.bucket}–${p.bucket + 5}</b>${p.value} deaths across ${a.games} games`,
  });

  $("#champion-table").innerHTML = `<table>
    <thead><tr><th>Champion</th><th>Games</th><th>Winrate</th><th>KDA</th><th>CS/min</th></tr></thead>
    <tbody>${a.champions
      .map(
        (c) =>
          `<tr><td>${c.champion}</td><td>${c.games}</td><td>${c.winrate}%</td><td>${c.kda}</td><td>${c.csPerMin}</td></tr>`
      )
      .join("")}</tbody>
  </table>`;
}

function renderMatches(games) {
  const fmtWhen = (ts) => {
    const days = Math.floor((Date.now() - ts) / 86400000);
    return days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
  };
  $("#match-list").innerHTML = games
    .map((g) => {
      const diff = g.csDiffAt14;
      const diffTxt = diff == null ? "" : `<span>CS@14 <b>${diff > 0 ? "+" : ""}${diff}</b></span>`;
      return `<div class="match ${g.win ? "win" : "loss"}">
        <div class="edge"></div>
        <div><div class="champ">${g.champion}</div><div class="vs">vs ${g.opponentChampion ?? "?"} · ${g.minutes} min</div></div>
        <div class="stats">
          <span><b>${g.kills}/${g.deaths}/${g.assists}</b> (${g.kda} KDA)</span>
          <span>CS <b>${g.csPerMin}</b>/min</span>
          <span>KP <b>${g.killParticipation ?? "–"}%</b></span>
          <span>DMG <b>${g.damageShare ?? "–"}%</b></span>
          <span>Vision <b>${g.visionPerMin}</b>/min</span>
          ${diffTxt}
        </div>
        <div class="when">${g.win ? "Victory" : "Defeat"}<br>${fmtWhen(g.endedAt)}</div>
      </div>`;
    })
    .join("");
}

// --- minimal markdown rendering for coach output --------------------------
function renderMarkdown(md) {
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const inline = (s) =>
    esc(s)
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/\*(.+?)\*/g, "<i>$1</i>")
      .replace(/`(.+?)`/g, "<code>$1</code>");
  const lines = md.split("\n");
  let html = "", inList = false;
  for (const line of lines) {
    const h = line.match(/^(#{1,3})\s+(.*)/);
    const li = line.match(/^\s*[-*]\s+(.*)/) || line.match(/^\s*\d+\.\s+(.*)/);
    if (li) {
      if (!inList) { html += "<ul>"; inList = true; }
      html += `<li>${inline(li[1])}</li>`;
      continue;
    }
    if (inList) { html += "</ul>"; inList = false; }
    if (h) html += `<h${h[1].length + 1}>${inline(h[2])}</h${h[1].length + 1}>`;
    else if (line.trim()) html += `<p>${inline(line)}</p>`;
  }
  if (inList) html += "</ul>";
  return html;
}

// --- coach ----------------------------------------------------------------
$("#coach-btn").addEventListener("click", async () => {
  const btn = $("#coach-btn");
  const out = $("#coach-output");
  btn.disabled = true;
  btn.textContent = "Thinking…";
  out.innerHTML = "<p class='muted'>Analyzing your last 20 ranked games…</p>";
  let buffer = "";
  try {
    const res = await fetch("/api/coach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 20 }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || `Request failed (${res.status})`);
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let sse = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sse += decoder.decode(value, { stream: true });
      const events = sse.split("\n\n");
      sse = events.pop();
      for (const ev of events) {
        const data = ev.replace(/^data: /, "");
        if (data === "[DONE]") continue;
        const parsed = JSON.parse(data);
        if (parsed.error) throw new Error(parsed.error);
        buffer += parsed.text ?? "";
        out.innerHTML = renderMarkdown(buffer);
      }
    }
  } catch (err) {
    out.innerHTML = `<p style="color:var(--critical)">${err.message}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Coach me";
  }
});

// --- boot -----------------------------------------------------------------
async function boot() {
  const config = await (await fetch("/api/config")).json();
  $("#riot-id").textContent = config.riotId.gameName
    ? `${config.riotId.gameName} #${config.riotId.tagLine}`
    : "LoL Coach";

  if (!config.riotKeySet) {
    $("#setup").classList.remove("hidden");
    $("#tab-overview").classList.add("hidden");
    $("#setup-steps").innerHTML = `
      <li>Log in at <a href="https://developer.riotgames.com" target="_blank">developer.riotgames.com</a> with your Riot account and copy the <b>Development API Key</b> (regenerate if expired — they last 24h).</li>
      <li>Copy <code>.env.example</code> to <code>.env</code> and paste the key as <code>RIOT_API_KEY</code>.</li>
      ${config.anthropicKeySet ? "" : "<li>For the AI Coach tab, also set <code>ANTHROPIC_API_KEY</code>.</li>"}
      <li>Restart the server (<code>npm start</code>) and refresh this page.</li>`;
    return;
  }

  $("#loading").classList.remove("hidden");
  // Cold fetches are throttled server-side; animate an indeterminate-ish bar.
  let pct = 0;
  const timer = setInterval(() => {
    pct = Math.min(pct + 2, 95);
    $("#progress-bar").style.width = `${pct}%`;
  }, 1200);

  try {
    const [summoner, matches] = await Promise.all([
      fetch("/api/summoner").then((r) => r.json()),
      fetch("/api/matches?count=20").then(async (r) => {
        if (!r.ok) throw new Error((await r.json()).error || "Failed to load matches");
        return r.json();
      }),
    ]);

    const solo = summoner.entries?.find?.((e) => e.queueType === "RANKED_SOLO_5x5");
    const rankText = solo
      ? `${solo.tier} ${solo.rank} · ${solo.leaguePoints} LP`
      : "Unranked";
    $("#rank-badge").textContent = rankText;

    renderOverview(matches, rankText);
    renderMatches(matches.games);
  } catch (err) {
    $("#loading-msg").textContent = `Error: ${err.message}`;
    $("#loading-msg").style.color = "var(--critical)";
    return;
  } finally {
    clearInterval(timer);
  }
  $("#loading").classList.add("hidden");
}

boot();
