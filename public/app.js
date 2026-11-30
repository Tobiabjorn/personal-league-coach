const $ = (sel) => document.querySelector(sel);

// --- champion icons (Riot Data Dragon CDN, no API key needed) --------------
let ddVersion = "15.1.1"; // fallback; replaced by the live latest at boot
async function loadDdragonVersion() {
  try {
    const versions = await (await fetch("https://ddragon.leagueoflegends.com/api/versions.json")).json();
    ddVersion = versions[0];
  } catch {}
}
// Match-v5 championName matches DDragon ids except a couple of legacy quirks.
const DD_FIXES = { FiddleSticks: "Fiddlesticks" };

// Spectator-v5 gives numeric champion ids — map them to DDragon ids/names.
let champById = {};
async function loadChampionMap() {
  if (Object.keys(champById).length) return;
  try {
    const data = await (
      await fetch(`https://ddragon.leagueoflegends.com/cdn/${ddVersion}/data/en_US/champion.json`)
    ).json();
    for (const c of Object.values(data.data)) champById[c.key] = c.id;
  } catch {}
}

// Games loaded at boot, reused by the live scout for matchup history.
let allGames = [];

// --- roles ------------------------------------------------------------------
// Averages only mean something within a role, so the Overview shows one role
// at a time. It defaults to the role played most in the loaded games.
const ROLE_NAMES = { TOP: "Top", JUNGLE: "Jungle", MIDDLE: "Mid", BOTTOM: "ADC", UTILITY: "Support" };
const roleName = (role) => ROLE_NAMES[role] ?? "All roles";
let matchData = null; // last /api/matches payload
let currentRole = null;
let benchmarkData = null; // last /api/benchmark payload

const roleGames = (role = currentRole) => (role ? allGames.filter((g) => g.role === role) : allGames);
const roleAgg = (role = currentRole) => matchData?.aggregatesByRole?.[role] ?? matchData?.aggregates ?? null;

// Challenger averages for a role. Benchmarks built before the per-role
// rebuild only hold ADC numbers. Mirrors src/benchmark.js benchmarkMetrics.
function benchFor(role = currentRole) {
  const b = benchmarkData;
  if (!b || !role) return null;
  if (b.roles) return b.roles[role]?.metrics ?? null;
  return role === "BOTTOM" ? b.metrics ?? null : null;
}

function renderRoleSwitch() {
  const roles = matchData?.aggregates?.roles ?? [];
  const el = $("#role-switch");
  el.classList.toggle("hidden", roles.length < 2);
  el.innerHTML = roles
    .map(
      (r) =>
        `<button class="seg-btn${r.role === currentRole ? " active" : ""}" data-role="${r.role}">${roleName(r.role)} <span class="seg-count">${r.games}</span></button>`
    )
    .join("");
  el.querySelectorAll(".seg-btn").forEach((btn) =>
    btn.addEventListener("click", () => {
      currentRole = btn.dataset.role;
      renderRoleView();
    })
  );
}

// Everything on the Overview that depends on the selected role.
function renderRoleView() {
  renderRoleSwitch();
  renderOverview();
  renderTrends(roleGames());
  renderGoal();
}
function champIcon(name, size = 32) {
  if (!name) return "";
  const id = DD_FIXES[name] ?? name;
  return `<img class="champ-icon" width="${size}" height="${size}" alt=""
    src="https://ddragon.leagueoflegends.com/cdn/${ddVersion}/img/champion/${id}.png"
    onerror="this.style.display='none'">`;
}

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

function lineChart(container, points, { tooltipFor }) {
  const W = 960, H = 200, padL = 44, padB = 20, padT = 10, padR = 12;
  if (points.length < 2) {
    container.innerHTML = `<p class="muted">Not enough snapshots yet — LP history builds up as you keep using the dashboard.</p>`;
    return;
  }
  const values = points.map((p) => p.value);
  const min = Math.min(...values) - 20, max = Math.max(...values) + 20;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, role: "img" });
  const x = (i) => padL + (i / (points.length - 1)) * (W - padL - padR);
  const y = (v) => padT + (H - padT - padB) * (1 - (v - min) / (max - min));

  // gridlines at division boundaries (every 100 absolute LP)
  for (let v = Math.ceil(min / 100) * 100; v <= max; v += 100) {
    svg.append(svgEl("line", { x1: padL, x2: W - padR, y1: y(v), y2: y(v), class: "grid-line" }));
    const label = svgEl("text", { x: padL - 6, y: y(v) + 3, "text-anchor": "end", class: "axis-label" });
    label.textContent = divisionName(v);
    svg.append(label);
  }

  const path = points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.value)}`).join(" ");
  svg.append(svgEl("path", { d: path, fill: "none", stroke: "var(--series-1)", "stroke-width": 2 }));
  points.forEach((p, i) => {
    const dot = svgEl("circle", { cx: x(i), cy: y(p.value), r: 4, fill: "var(--series-1)" });
    attachTooltip(dot, tooltipFor(p));
    svg.append(dot);
  });

  container.classList.add("chart");
  container.replaceChildren(svg);
}

const TIERS = ["IRON", "BRONZE", "SILVER", "GOLD", "PLATINUM", "EMERALD", "DIAMOND", "MASTER", "GRANDMASTER", "CHALLENGER"];
const DIVS = { IV: 0, III: 1, II: 2, I: 3 };
function absLp(s) {
  const t = TIERS.indexOf(s.tier);
  return t * 400 + (DIVS[s.division] ?? 0) * 100 + s.lp;
}
function divisionName(abs) {
  const t = TIERS[Math.floor(abs / 400)] ?? "?";
  const d = ["IV", "III", "II", "I"][Math.floor((abs % 400) / 100)] ?? "";
  return `${t.slice(0, 1)}${t.slice(1, 3).toLowerCase()} ${d}`;
}

const TREND_METRICS = [
  { key: "csPerMin", label: "CS/min", better: "higher", digits: 1, roles: (r) => r !== "UTILITY" },
  { key: "killParticipation", label: "KP%", better: "higher", digits: 0 },
  { key: "visionPerMin", label: "Vision/min", better: "higher", digits: 2 },
  { key: "controlWards", label: "Control wards", better: "higher", digits: 1, roles: (r) => r === "UTILITY" },
  { key: "deaths", label: "Deaths", better: "lower", digits: 1 },
  { key: "kda", label: "KDA", better: "higher", digits: 1 },
  { key: "damageShare", label: "DMG share%", better: "higher", digits: 0 },
];

function renderTrends(games) {
  const panel = $("#trends-panel");
  panel.classList.toggle("hidden", games.length < 14);
  if (games.length < 14) return;
  const half = Math.floor(games.length / 2);
  $("#trends-tag").textContent = `${roleName(currentRole)} · last ${half} vs previous ${half}`;
  // A support's CS says nothing; their control wards do.
  const metrics = TREND_METRICS.filter((m) => !m.roles || m.roles(currentRole));
  const recent = games.slice(0, half), previous = games.slice(half, half * 2);
  const avg = (list, key) => {
    const v = list.map((g) => g[key]).filter((x) => x != null);
    return v.reduce((s, x) => s + x, 0) / (v.length || 1);
  };
  $("#trends").innerHTML = metrics.map((m) => {
    const now = avg(recent, m.key), before = avg(previous, m.key);
    const delta = now - before;
    const improving = m.better === "higher" ? delta > 0 : delta < 0;
    const flat = Math.abs(delta) < 0.005;
    const arrow = flat ? "→" : delta > 0 ? "↑" : "↓";
    const cls = flat ? "" : improving ? "up" : "down";
    return `<div class="trend ${cls}">
      <div class="label">${m.label}</div>
      <div class="value">${now.toFixed(m.digits)} <span class="arrow">${arrow}</span></div>
      <div class="sub">was ${before.toFixed(m.digits)}</div>
    </div>`;
  }).join("");
}

// --- rendering ------------------------------------------------------------
function tile(label, value, sub = "", dir = "") {
  return `<div class="tile"><div class="label">${label}</div><div class="value ${dir}">${value}</div><div class="sub">${sub}</div></div>`;
}

function renderOverview() {
  const all = matchData?.aggregates; // every role: streak, form, champion pool
  const a = roleAgg(); // the selected role: everything that is an average
  if (!all || !a) return;
  const games = roleGames();
  const support = currentRole === "UTILITY";
  const bench = benchFor();
  const vsChallenger = (key, unit = "") =>
    bench?.[key] != null ? `Challenger ${roleName(currentRole)}: ${bench[key]}${unit}` : "";

  const form = all.recentForm
    .map((r) => `<span class="${r.toLowerCase()}">${r}</span>`)
    .join("");

  $("#stat-tiles").innerHTML =
    tile("Winrate", `${a.winrate}%`, `${a.wins}W ${a.losses}L · last ${a.games} as ${roleName(currentRole)}`, a.winrate >= 50 ? "up" : "down") +
    tile("Streak", `${all.streak.length}${all.streak.type}`, all.streak.type === "W" ? "keep it rolling" : "consider a break", all.streak.type === "W" ? "up" : "down") +
    (support
      ? tile("Control wards / game", a.avgControlWards, vsChallenger("controlWards"))
      : tile("CS / min", a.avgCsPerMin, vsChallenger("csPerMin"))) +
    tile("Kill participation", `${Math.round(a.avgKillParticipation)}%`, vsChallenger("killParticipation", "%")) +
    tile("Vision / min", a.avgVisionPerMin, vsChallenger("visionPerMin")) +
    tile(
      "Deaths / game",
      a.avgDeaths,
      support || a.avgGoldDiffAt14 == null
        ? vsChallenger("deaths")
        : `gold diff @14: ${a.avgGoldDiffAt14 > 0 ? "+" : ""}${a.avgGoldDiffAt14}`
    ) +
    `<div class="tile tile-wide">
       <div class="label">Recent form</div>
       <div class="form-strip">${form}</div>
       <div class="sub">last ${all.recentForm.length} games, all roles · newest first</div>
     </div>`;

  // The per-game chart follows the stat that defines the role: vision for a
  // support, farm for everyone else.
  const chart = support
    ? { key: "visionPerMin", title: "Vision per minute", unit: "vision/min" }
    : { key: "csPerMin", title: "CS per minute", unit: "CS/min" };
  const benchValue = bench?.[chart.key] ?? null;
  $("#chart-main-title").innerHTML =
    `${chart.title} <span class="tag">${roleName(currentRole)} · newest first${benchValue != null ? ` · Challenger ${benchValue}` : ""}</span>`;
  barChart($("#chart-cs"), games.map((g, i) => ({
    value: g[chart.key],
    loss: !g.win,
    label: i === 0 ? "new" : i === games.length - 1 ? "old" : "",
    g,
  })), {
    benchmark: benchValue,
    yLabel: `${chart.title} per game`,
    tooltipFor: (p) =>
      `<b>${p.g.champion} ${p.g.win ? "win" : "loss"} vs ${p.g.opponentChampion ?? "?"}</b>` +
      `${p.g[chart.key]} ${chart.unit} · ${p.g.kills}/${p.g.deaths}/${p.g.assists} · ${p.g.minutes} min`,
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
    tooltipFor: (p) => `<b>Minutes ${p.bucket}–${p.bucket + 5}</b>${p.value} deaths across ${a.games} ${roleName(currentRole)} games`,
  });

  // Sidebar identity: use the most-played champion as the avatar (no extra API call).
  const topChamp = all.champions[0]?.champion;
  if (topChamp) {
    $("#profile-avatar").style.backgroundImage =
      `url("https://ddragon.leagueoflegends.com/cdn/${ddVersion}/img/champion/${DD_FIXES[topChamp] ?? topChamp}.png")`;
  }
  $("#foot-patch").textContent = ddVersion;

  $("#champion-table").innerHTML = `<table>
    <thead><tr><th>Champion</th><th>Role</th><th>Games</th><th>Winrate</th><th>KDA</th><th>CS/min</th></tr></thead>
    <tbody>${all.champions
      .map(
        (c) =>
          `<tr><td><span class="champ-cell">${champIcon(c.champion, 28)}${c.champion}</span></td><td class="muted">${roleName(c.role)}</td><td>${c.games}</td><td class="${c.winrate >= 50 ? "pos" : "neg"}">${c.winrate}%</td><td>${c.kda}</td><td>${c.role === "UTILITY" ? "–" : c.csPerMin}</td></tr>`
      )
      .join("")}</tbody>
  </table>`;
}

function renderMatches(games) {
  const dayLabel = (ts) => {
    const days = Math.floor(
      (new Date().setHours(0, 0, 0, 0) - new Date(ts).setHours(0, 0, 0, 0)) / 86400000
    );
    if (days === 0) return "Today";
    if (days === 1) return "Yesterday";
    if (days < 7) return `${days} days ago`;
    return new Date(ts).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  };
  const stat = (label, value) => `<div class="ms"><span>${label}</span><b>${value}</b></div>`;

  let html = "";
  let currentDay = null;
  for (const g of games) {
    const day = dayLabel(g.endedAt);
    if (day !== currentDay) {
      currentDay = day;
      const dayGames = games.filter((x) => dayLabel(x.endedAt) === day);
      const w = dayGames.filter((x) => x.win).length;
      html += `<div class="day-sep"><span>${day}</span><i></i><em>${w}W ${dayGames.length - w}L</em></div>`;
    }
    const diff = g.csDiffAt14;
    html += `<div class="match ${g.win ? "win" : "loss"}">
      <div class="edge"></div>
      <div class="m-champ">
        ${champIcon(g.champion, 42)}
        <div class="m-champ-meta">
          <div class="champ">${g.champion} <span class="role-tag">${roleName(g.role)}</span></div>
          <div class="vs">vs ${champIcon(g.opponentChampion, 15)} ${g.opponentChampion ?? "?"}</div>
        </div>
      </div>
      <div class="m-kda">
        <div class="kda-line">${g.kills} <span class="sep">/</span> <span class="d">${g.deaths}</span> <span class="sep">/</span> ${g.assists}</div>
        <div class="kda-ratio">${g.kda} KDA</div>
      </div>
      <div class="m-stats">
        ${g.role === "UTILITY"
          ? stat("Wards", `${g.wardsPlaced} <em>(${g.controlWards} ctrl)</em>`)
          : stat("CS", `${g.cs} <em>(${g.csPerMin})</em>`)}
        ${stat("KP", `${g.killParticipation ?? "–"}%`)}
        ${stat("DMG", `${g.damageShare ?? "–"}%`)}
        ${stat("Vision", g.visionPerMin)}
        ${diff == null || g.role === "UTILITY" ? "" : stat("CS@14", `${diff > 0 ? "+" : ""}${diff}`)}
      </div>
      <div class="m-meta">
        <div class="result ${g.win ? "win" : "loss"}">${g.win ? "Victory" : "Defeat"}</div>
        <div class="when">${g.minutes} min</div>
        <button class="btn ghost analyze-btn" data-match="${g.matchId}">Analyze</button>
      </div>
    </div>
    <article class="postgame prose hidden" id="pg-${g.matchId}"></article>`;
  }
  $("#match-list").innerHTML = html;

  document.querySelectorAll(".analyze-btn").forEach((btn) =>
    btn.addEventListener("click", () => runPostGame(btn.dataset.match, btn))
  );
}

// --- post-game scorecard ----------------------------------------------------
// Computed locally from data already loaded, so it renders instantly and costs
// nothing — the AI review below it adds the narrative.
// `roles` limits a metric to the roles where it says something.
const LANER = (r) => r !== "UTILITY";
const SCORE_METRICS = [
  { key: "csPerMin", label: "CS / min", avg: (a) => a.avgCsPerMin, digits: 1, better: "higher", roles: LANER },
  { key: "kda", label: "KDA", avg: (a) => a.avgKda, digits: 2, better: "higher" },
  { key: "deaths", label: "Deaths", avg: (a) => a.avgDeaths, digits: 1, better: "lower" },
  { key: "killParticipation", label: "Kill part.", avg: (a) => a.avgKillParticipation, digits: 0, unit: "%", better: "higher" },
  { key: "damageShare", label: "Damage share", avg: (a) => a.avgDamageShare, digits: 0, unit: "%", better: "higher" },
  { key: "visionPerMin", label: "Vision / min", avg: (a) => a.avgVisionPerMin, digits: 2, better: "higher" },
  { key: "controlWards", label: "Control wards", avg: (a) => a.avgControlWards, digits: 1, better: "higher", roles: (r) => r === "UTILITY" },
  { key: "csDiffAt14", label: "CS diff @14", avg: (a) => a.avgCsDiffAt14, digits: 0, better: "higher", signed: true, roles: LANER },
  { key: "goldDiffAt14", label: "Gold diff @14", avg: (a) => a.avgGoldDiffAt14, digits: 0, better: "higher", signed: true, roles: LANER },
];

function scorecardHtml(game) {
  // Compared with your other games in the same role, never a mix of roles.
  const agg = matchData?.aggregatesByRole?.[game.role];
  if (!agg) return "";
  const metrics = SCORE_METRICS.filter((m) => !m.roles || m.roles(game.role));
  const cells = metrics.map((m) => {
    const value = game[m.key];
    const avg = m.avg(agg);
    if (value == null || avg == null) return "";
    const delta = value - avg;
    const better = m.better === "lower" ? delta < 0 : delta > 0;
    const meaningful = Math.abs(delta) > Math.max(0.05, Math.abs(avg) * 0.04);
    const cls = !meaningful ? "flat" : better ? "good" : "bad";
    const sign = delta > 0 ? "+" : "";
    return `<div class="sc-cell ${cls}">
      <div class="sc-label">${m.label}</div>
      <div class="sc-value">${m.signed && value > 0 ? "+" : ""}${value.toFixed(m.digits)}${m.unit ?? ""}</div>
      <div class="sc-delta">${sign}${delta.toFixed(m.digits)} vs avg</div>
    </div>`;
  }).join("");
  const strong = metrics.filter((m) => {
    const v = game[m.key], a = m.avg(agg);
    if (v == null || a == null) return false;
    return m.better === "lower" ? v < a : v > a;
  }).length;
  return `<div class="scorecard">
    <div class="sc-head">
      <span class="section-label">This game vs your ${roleName(game.role)} average</span>
      <span class="sc-summary">${strong} of ${metrics.length} above your baseline</span>
    </div>
    <div class="sc-grid">${cells}</div>
  </div>`;
}

// --- post-game review -------------------------------------------------------
async function runPostGame(matchId, btn, { force = false } = {}) {
  const out = $(`#pg-${matchId}`);
  const game = allGames.find((g) => g.matchId === matchId);
  const card = game ? scorecardHtml(game) : "";
  out.classList.remove("hidden");

  // A saved review is shown instantly rather than paying for it twice.
  if (!force) {
    try {
      const { report } = await (await fetch(`/api/reports/match/${matchId}`)).json();
      if (report) {
        out.innerHTML =
          card +
          `<div class="report-stamp muted">Saved review · ${relTime(report.createdAt)}` +
          ` <button class="btn ghost regen-btn" data-match="${matchId}">Regenerate</button></div>` +
          renderMarkdown(report.text);
        out.querySelector(".regen-btn").addEventListener("click", () =>
          runPostGame(matchId, btn, { force: true })
        );
        btn.textContent = "Hide";
        btn.onclick = () => {
          out.classList.add("hidden");
          btn.textContent = "Analyze";
          btn.onclick = null;
          btn.addEventListener("click", () => runPostGame(matchId, btn), { once: true });
        };
        return;
      }
    } catch {}
  }

  btn.disabled = true;
  btn.textContent = "Analyzing…";
  out.innerHTML = card + `<p class="muted">Reading the timeline — lane curve, every death, objectives…</p>`;
  let buffer = "";
  try {
    await streamSse("/api/postgame", { matchId }, (delta) => {
      buffer += delta;
      out.innerHTML = card + renderMarkdown(buffer);
    });
  } catch (err) {
    out.innerHTML = card + `<p style="color:var(--critical)">${err.message}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Analyze";
  }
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

// --- lane matchups & ban priorities ----------------------------------------
async function loadMatchups() {
  try {
    const { matchups, banSuggestions, gamesUsed } = await (await fetch("/api/matchups")).json();
    window._matchups = { matchups, banSuggestions };
    $("#matchup-meta").textContent = `How you do against each enemy pick, from ${gamesUsed} cached ranked games.`;
    $("#foot-games").textContent = gamesUsed;
    const bans = banSuggestions.slice(0, 3);
    $("#ban-priorities").innerHTML = bans.length
      ? `<div class="ban-chips">Ban priority: ${bans
          .map(
            (b) =>
              `<span class="ban-chip">${champIcon(b.champion, 20)} ${b.champion} <span class="muted">${b.wins}W–${b.losses}L</span></span>`
          )
          .join("")}</div>`
      : `<p class="muted">No clear ban candidates yet — needs 2+ lane games against a champion with a losing record.</p>`;
    const rows = matchups.filter((m) => m.games >= 1);
    $("#matchup-table").innerHTML = `<table>
      <thead><tr><th>Vs champion</th><th>Games</th><th>Record</th><th>Winrate</th><th>CS diff @14</th><th>Gold diff @14</th></tr></thead>
      <tbody>${rows
        .map(
          (m) => `<tr>
            <td><span class="champ-cell">${champIcon(m.champion, 28)}${m.champion}${m.role && m.role !== "BOTTOM" ? ` <span class="muted">(${m.role.toLowerCase()})</span>` : ""}</span></td>
            <td>${m.games}</td><td>${m.wins}W–${m.losses}L</td>
            <td class="${m.winrate >= 50 ? "pos" : "neg"}">${m.winrate}%</td>
            <td>${m.avgCsDiffAt14 == null ? "–" : (m.avgCsDiffAt14 > 0 ? "+" : "") + m.avgCsDiffAt14}</td>
            <td>${m.avgGoldDiffAt14 == null ? "–" : (m.avgGoldDiffAt14 > 0 ? "+" : "") + m.avgGoldDiffAt14}</td>
          </tr>`
        )
        .join("")}</tbody></table>`;
  } catch {}
}

// --- position heatmap -------------------------------------------------------
const MAP_MAX = 14820;
const GRID = 24;
// Riot's map11 bounds — the rendered rift image covers slightly more than the
// playable area, so use these to line coordinates up with the artwork.
const MAP_MIN_X = -120, MAP_MAX_X = 14870;
const MAP_MIN_Y = -120, MAP_MAX_Y = 14980;
let mapEvents = null;
let mapFilter = { type: "death", from: 0, to: 99 };

// Game coords -> 512x512 SVG space (game y grows upward, SVG y grows downward).
const mx = (x) => ((x - MAP_MIN_X) / (MAP_MAX_X - MAP_MIN_X)) * 512;
const my = (y) => (1 - (y - MAP_MIN_Y) / (MAP_MAX_Y - MAP_MIN_Y)) * 512;

function renderMap() {
  if (!mapEvents) return;
  const { events, games } = mapEvents;
  const points = events.filter(
    (e) => e.type === mapFilter.type && e.minute >= mapFilter.from && e.minute < mapFilter.to
  );

  // bin into a grid
  const cells = new Map();
  for (const e of points) {
    const i = Math.min(GRID - 1, Math.max(0, Math.floor((mx(e.x) / 512) * GRID)));
    const j = Math.min(GRID - 1, Math.max(0, Math.floor(((512 - my(e.y)) / 512) * GRID)));
    const key = `${i},${j}`;
    cells.set(key, (cells.get(key) ?? 0) + 1);
  }
  const max = Math.max(1, ...cells.values());

  const usingFallback = !mapImage.startsWith("/");
  const svg = svgEl("svg", {
    viewBox: "0 0 512 512",
    role: "img",
    // The Data Dragon fallback is a pale minimap: multiply reads there, while
    // screen is right for the dark high-detail render.
    class: usingFallback ? "map-svg pale" : "map-svg",
  });
  svg.setAttribute("aria-label", `${mapFilter.type} positions across ${games} games`);

  // blur filter so the binned grid reads as a smooth heat layer
  const defs = svgEl("defs", {});
  const filter = svgEl("filter", { id: "heat-blur", x: "-10%", y: "-10%", width: "120%", height: "120%" });
  filter.append(svgEl("feGaussianBlur", { stdDeviation: 5 }));
  defs.append(filter);
  svg.append(defs);

  // real Summoner's Rift artwork from Riot's CDN
  const img = svgEl("image", { x: 0, y: 0, width: 512, height: 512, href: mapImageUrl() });
  img.setAttribute("preserveAspectRatio", "none");
  svg.append(img);
  // scrim so the heat layer stays legible over the artwork
  svg.append(svgEl("rect", { x: 0, y: 0, width: 512, height: 512, class: "map-scrim" }));

  const cell = 512 / GRID;
  const heat = svgEl("g", { filter: "url(#heat-blur)", class: "heat-layer" });
  // Density is heavily skewed — most cells hold one or two events while a
  // hotspot holds dozens. A linear scale paints the whole map with the lowest
  // colour, so intensity rides a power curve instead.
  const intensity = (count) => Math.pow(count / max, 0.75);
  for (const [key, count] of cells) {
    const [i, j] = key.split(",").map(Number);
    const t = intensity(count);
    heat.append(
      svgEl("rect", {
        x: i * cell,
        y: 512 - (j + 1) * cell,
        width: cell,
        height: cell,
        fill: `var(--heat-${Math.min(6, Math.max(1, Math.ceil(t * 6)))})`,
        "fill-opacity": Math.min(0.95, t * 1.15),
      })
    );
  }
  svg.append(heat);

  // transparent hit layer on top — the blurred cells are hard to target
  const hits = svgEl("g", {});
  for (const [key, count] of cells) {
    const [i, j] = key.split(",").map(Number);
    const rect = svgEl("rect", {
      x: i * cell,
      y: 512 - (j + 1) * cell,
      width: cell,
      height: cell,
      class: "map-cell",
    });
    const gx = MAP_MIN_X + ((i + 0.5) / GRID) * (MAP_MAX_X - MAP_MIN_X);
    const gy = MAP_MIN_Y + ((j + 0.5) / GRID) * (MAP_MAX_Y - MAP_MIN_Y);
    attachTooltip(rect, `<b>${count} ${mapFilter.type}${count === 1 ? "" : "s"}</b>${zoneName(gx, gy)}`);
    hits.append(rect);
  }
  svg.append(hits);

  const chart = $("#map-chart");
  chart.classList.add("chart");
  chart.replaceChildren(svg);

  // zone ranking
  const byZone = {};
  for (const e of points) byZone[e.zone] = (byZone[e.zone] ?? 0) + 1;
  const ranked = Object.entries(byZone).sort((a, b) => b[1] - a[1]);
  const total = points.length || 1;
  $("#map-zones").innerHTML = ranked.length
    ? ranked
        .map(([zone, count]) => {
          const pct = Math.round((count / total) * 100);
          return `<div class="zone-row">
            <div class="zone-name">${zone}</div>
            <div class="zone-bar"><div style="width:${pct}%"></div></div>
            <div class="zone-count">${count} <span class="muted">${pct}%</span></div>
          </div>`;
        })
        .join("")
    : `<p class="muted">No ${mapFilter.type}s in this window.</p>`;

  $("#map-sub").textContent =
    `${points.length} ${mapFilter.type}${points.length === 1 ? "" : "s"} across ${games} cached ranked games` +
    `${mapFilter.to < 99 || mapFilter.from > 0 ? ` (minutes ${mapFilter.from}–${mapFilter.to === 99 ? "end" : mapFilter.to})` : ""}. Red-side games are mirrored so you're always bottom-left.`;

  $("#map-legend").innerHTML =
    `<span class="muted">Fewer</span>` + // green -> red

    [1, 2, 3, 4, 5, 6].map((s) => `<i style="background:var(--heat-${s})"></i>`).join("") +
    `<span class="muted">More (max ${max} in one cell)</span>`;
}

// Prefers a local high-detail rift render (public/rift.jpg|png|webp) and falls
// back to Data Dragon's flat minimap, which is much less readable under a heat
// overlay. Resolved once per page load.
let mapImage = null;
async function resolveMapImage() {
  if (mapImage) return mapImage;
  for (const candidate of ["/rift.jpg", "/rift.png", "/rift.webp"]) {
    try {
      const res = await fetch(candidate, { method: "HEAD" });
      if (res.ok && (res.headers.get("content-type") ?? "").startsWith("image/")) {
        mapImage = candidate;
        return mapImage;
      }
    } catch {}
  }
  mapImage = `https://ddragon.leagueoflegends.com/cdn/${ddVersion}/img/map/map11.png`;
  return mapImage;
}
const mapImageUrl = () => mapImage;

// Mirrors src/heatmap.js zoneOf so tooltips can name a cell client-side.
function zoneName(x, y) {
  const nx = x / MAP_MAX, ny = y / MAP_MAX;
  if (nx < 0.15 && ny < 0.15) return "Your base";
  if (nx > 0.85 && ny > 0.85) return "Enemy base";
  if (Math.abs(nx - ny) / Math.SQRT2 < 0.06) return "Mid lane";
  if (nx < 0.12 || ny > 0.88) return "Top lane";
  if (ny < 0.12 || nx > 0.88) return "Bot lane";
  if (Math.abs(nx + ny - 1) / Math.SQRT2 < 0.07) return "River";
  return `${nx + ny > 1 ? "Enemy" : "Your"} ${ny > nx ? "top-side" : "bot-side"} jungle`;
}

document.querySelectorAll("#map-type .seg-btn").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll("#map-type .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    mapFilter.type = btn.dataset.type;
    renderMap();
  })
);
document.querySelectorAll("#map-time .seg-btn").forEach((btn) =>
  btn.addEventListener("click", () => {
    document.querySelectorAll("#map-time .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    mapFilter.from = Number(btn.dataset.from);
    mapFilter.to = Number(btn.dataset.to);
    renderMap();
  })
);

async function loadMap() {
  if (mapEvents) return;
  try {
    await loadDdragonVersion(); // needed for the fallback artwork URL
    await resolveMapImage();
    mapEvents = await (await fetch("/api/heatmap")).json();
    renderMap();
  } catch {
    $("#map-sub").textContent = "Couldn't load positional data.";
  }
}

// --- goal: challenger benchmark for the selected role ------------------------
// Every skill is scored relative to the Challenger average for the same role,
// which always sits at PAR. That keeps one scale working for every role — a
// support's 2.5 vision/min and an ADC's 0.7 are both "at Challenger level".
const PAR = 75;
const SKILLS = [
  { key: "kda", skill: "Fighting", metric: "KDA", you: (a) => a.avgKda, digits: 1, better: "higher" },
  { key: "csPerMin", skill: "Farming", metric: "CS / min", you: (a) => a.avgCsPerMin, digits: 1, better: "higher", roles: LANER },
  { key: "goldPerMin", skill: "Economy", metric: "Gold / min", you: (a) => a.avgGoldPerMin, digits: 0, better: "higher", roles: LANER },
  // Not for supports: their damage share is set by champion class (tank vs mage), not by skill.
  { key: "damageShare", skill: "Aggression", metric: "Damage share %", you: (a) => a.avgDamageShare, digits: 0, better: "higher", roles: LANER },
  { key: "killParticipation", skill: "Teamplay", metric: "Kill participation %", you: (a) => a.avgKillParticipation, digits: 0, better: "higher" },
  { key: "deaths", skill: "Survivability", metric: "Deaths / game", you: (a) => a.avgDeaths, digits: 1, better: "lower" },
  { key: "visionPerMin", skill: "Vision", metric: "Vision / min", you: (a) => a.avgVisionPerMin, digits: 2, better: "higher" },
  { key: "controlWards", skill: "Map control", metric: "Control wards / game", you: (a) => a.avgControlWards, digits: 1, better: "higher", roles: (r) => r === "UTILITY" },
];

const scoreOf = (s, value, bench) => {
  if (value == null || bench == null || bench <= 0) return null;
  const ratio = s.better === "lower" ? (value <= 0 ? 2 : bench / value) : value / bench;
  return Math.max(0, Math.min(100, Math.round(ratio * PAR)));
};

function radarChart(container, rows) {
  const SIZE = 380, C = SIZE / 2, R = 132;
  // Side padding so the left- and right-hand axis labels aren't clipped.
  const PAD = 56;
  const svg = svgEl("svg", { viewBox: `${-PAD} 0 ${SIZE + PAD * 2} ${SIZE}`, role: "img" });
  svg.setAttribute("aria-label", `Skill profile: you versus Challenger ${roleName(currentRole)} players`);
  const n = rows.length;
  const angle = (i) => (i / n) * Math.PI * 2 - Math.PI / 2;
  const pt = (i, pct) => [C + Math.cos(angle(i)) * R * pct, C + Math.sin(angle(i)) * R * pct];
  const poly = (pcts) => pcts.map((p, i) => pt(i, p).map((v) => v.toFixed(1)).join(",")).join(" ");

  // rings + spokes
  for (const ring of [0.25, 0.5, 0.75, 1]) {
    svg.append(svgEl("polygon", { points: poly(rows.map(() => ring)), class: "radar-ring" }));
  }
  rows.forEach((_, i) => {
    const [x, y] = pt(i, 1);
    svg.append(svgEl("line", { x1: C, y1: C, x2: x, y2: y, class: "radar-spoke" }));
  });

  // benchmark first so your shape sits on top
  svg.append(svgEl("polygon", { points: poly(rows.map((r) => (r.bench ?? 0) / 100)), class: "radar-poly bench" }));
  svg.append(svgEl("polygon", { points: poly(rows.map((r) => r.score / 100)), class: "radar-poly you" }));

  rows.forEach((r, i) => {
    const [x, y] = pt(i, r.score / 100);
    const dot = svgEl("circle", { cx: x, cy: y, r: 4, class: "radar-dot" });
    attachTooltip(
      dot,
      `<b>${r.skill} — ${r.score}/100</b>${r.metric}: ${r.value?.toFixed(r.digits)} (Challenger ${r.benchValue?.toFixed(r.digits)})`
    );
    svg.append(dot);

    const [lx, ly] = pt(i, 1.22);
    const label = svgEl("text", {
      x: lx, y: ly,
      "text-anchor": Math.abs(lx - C) < 12 ? "middle" : lx > C ? "start" : "end",
      class: `radar-label${r.gap < 0 ? " behind" : ""}`,
    });
    label.textContent = r.skill;
    svg.append(label);
    const val = svgEl("text", {
      x: lx, y: ly + 13,
      "text-anchor": Math.abs(lx - C) < 12 ? "middle" : lx > C ? "start" : "end",
      class: "radar-value",
    });
    val.textContent = r.score;
    svg.append(val);
  });

  container.classList.add("chart");
  container.replaceChildren(svg);
}

let goalTimer = null;

function renderGoal() {
  const list = $("#goal-list");
  const agg = roleAgg();
  const benchmark = benchmarkData;
  const role = roleName(currentRole);
  const metrics = benchFor();
  $("#goal-tag").textContent = `vs Challenger ${role}`;
  $("#goal-build").textContent = benchmark ? "Resample" : "Build benchmark";
  if (!metrics) {
    $("#goal-radar").replaceChildren();
    $("#goal-focus").innerHTML = "";
    $("#goal-sub").textContent = "Your recent games vs. averages sampled from Challenger players in the same role.";
    list.innerHTML = benchmark
      ? `<p class="muted">The saved benchmark has no ${role} numbers — it predates per-role sampling. Hit Resample (about 4 minutes) to sample every role.</p>`
      : `<p class="muted">No benchmark yet. Build one — it samples ~140 live Challenger games (about 4 minutes) and shows exactly where your numbers fall short of that level in each role.</p>`;
    return;
  }
  if (!agg) return;
  const sample = benchmark.roles?.[currentRole]?.sampleGames ?? benchmark.sampleGames;
  const age = Math.floor((Date.now() - benchmark.createdAt) / 86400000);
  $("#goal-sub").innerHTML =
    `Your last ${agg.games} ${role} games vs. ${sample} ${role} games by Challenger ${benchmark.region ?? ""} players` +
    `${age > 30 ? `, sampled ${age} days ago — worth a resample` : ""}. ` +
    `<span class="legend-dot you"></span>You <span class="legend-dot bench"></span>Challenger`;

  const rows = SKILLS.filter((s) => !s.roles || s.roles(currentRole)).map((s) => {
    const value = s.you(agg);
    const benchValue = metrics[s.key];
    const score = scoreOf(s, value, benchValue);
    return { ...s, value, benchValue, score, bench: PAR, gap: score - PAR };
  }).filter((r) => r.score != null);

  radarChart($("#goal-radar"), rows);

  // The weakest skill relative to Challenger — the one worth working on.
  const focus = [...rows].sort((a, b) => a.gap - b.gap)[0];
  $("#goal-focus").innerHTML = focus
    ? `<div class="focus-card">
        <div class="focus-card-label">Skill to focus <span class="muted">vs Challenger ${role}</span></div>
        <div class="focus-card-skill">${focus.skill}</div>
        <div class="focus-card-scores">
          <b class="${focus.gap < 0 ? "neg-text" : "pos-text"}">${focus.score}</b>
          <span class="muted">vs</span> <b>${focus.bench}</b>
          <span class="muted">· ${focus.metric} ${focus.value.toFixed(focus.digits)} vs ${focus.benchValue.toFixed(focus.digits)}</span>
        </div>
        <p class="muted">${
          focus.gap < 0
            ? "Biggest gap to Challenger level — improving this moves your rating most."
            : "You're ahead of the Challenger sample on every tracked skill."
        }</p>
      </div>`
    : "";

  list.innerHTML = rows
    .slice()
    .sort((a, b) => a.gap - b.gap)
    .map((r) => {
      const ahead = r.gap >= 0;
      return `<div class="skill-row">
        <div class="skill-name">${r.skill} <span class="muted">${r.metric}</span></div>
        <div class="skill-scores">
          <b class="${ahead ? "pos-text" : "neg-text"}">${r.score}</b>
          <span class="muted">vs ${r.bench}</span>
        </div>
        <div class="skill-bars">
          <div class="skill-bar you ${ahead ? "ahead" : "behind"}" style="width:${r.score}%"></div>
          <div class="skill-bar bench" style="width:${r.bench}%"></div>
        </div>
      </div>`;
    })
    .join("");
}

async function loadGoal() {
  try {
    const { benchmark, job } = await (await fetch("/api/benchmark")).json();
    const btn = $("#goal-build");
    if (job.running) {
      btn.disabled = true;
      btn.textContent = job.note ?? `Sampling games ${job.done}/${job.total}…`;
      if (!goalTimer) goalTimer = setInterval(loadGoal, 4000);
      return;
    }
    clearInterval(goalTimer);
    goalTimer = null;
    btn.disabled = false;
    benchmarkData = benchmark;
    // The tiles and the per-game chart quote the benchmark too.
    renderOverview();
    renderGoal();
    if (job.error) btn.textContent = "Failed — retry";
  } catch {}
}

$("#goal-build").addEventListener("click", async () => {
  await fetch("/api/benchmark/build", { method: "POST" });
  if (!goalTimer) goalTimer = setInterval(loadGoal, 4000);
  loadGoal();
});

// --- backfill ---------------------------------------------------------------
let backfillTimer = null;
async function pollBackfill() {
  const btn = $("#backfill-btn");
  const status = await (await fetch("/api/backfill")).json();
  if (status.running) {
    btn.disabled = true;
    btn.textContent = `Backfilling ${status.done}/${status.total}…`;
    return;
  }
  clearInterval(backfillTimer);
  backfillTimer = null;
  btn.disabled = false;
  if (status.error) {
    btn.textContent = "Backfill failed — retry";
  } else if (status.finishedAt) {
    btn.textContent = "Backfill more";
    loadMatchups(); // refresh with the deeper history
  }
}

$("#backfill-btn").addEventListener("click", async () => {
  await fetch("/api/backfill", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ count: 200 }),
  });
  if (!backfillTimer) backfillTimer = setInterval(pollBackfill, 4000);
  pollBackfill();
});

// Resume progress display if a backfill is already running when the page loads.
(async () => {
  try {
    const status = await (await fetch("/api/backfill")).json();
    if (status.running && !backfillTimer) {
      backfillTimer = setInterval(pollBackfill, 4000);
      pollBackfill();
    }
  } catch {}
})();

// --- champ select coach (LCU) ----------------------------------------------
let csTimer = null;
let csDraft = null;

function championName(id) {
  return champById[id] ?? `Champion ${id}`;
}

function renderChampSelect(state) {
  const out = $("#cs-output");
  const statusEl = $("#cs-status");
  const adviceBtn = $("#cs-advice-btn");
  csDraft = null;

  if (state.status === "client_not_running") {
    statusEl.textContent = "League client not detected — start League and keep this tab open.";
    out.innerHTML = "";
    adviceBtn.classList.add("hidden");
    return;
  }
  if (state.status === "not_in_champselect") {
    statusEl.textContent = "Client found ✓ — waiting for a champ select to start (checks every 3s).";
    out.innerHTML = "";
    adviceBtn.classList.add("hidden");
    return;
  }

  statusEl.textContent = `In champ select — ${state.phase ?? "draft"} phase${state.myPosition ? ` · you are ${state.myPosition}` : ""}`;
  adviceBtn.classList.remove("hidden");
  $("#cs-auto-wrap").classList.remove("hidden");

  const names = (ids) => ids.map((id) => championName(id));
  const draft = {
    phase: state.phase,
    myPosition: state.myPosition,
    myPickOrIntent: state.myChampionId ? championName(state.myChampionId) : null,
    myTeamPicks: state.myTeam.filter((p) => p.championId).map((p) => `${championName(p.championId)}${p.position ? ` (${p.position})` : ""}`),
    enemyPicks: names(state.enemyPicks),
    allyBans: names(state.allyBans),
    enemyBans: names(state.enemyBans),
  };
  csDraft = draft;

  const banned = new Set([...draft.allyBans, ...draft.enemyBans, ...draft.enemyPicks]);
  const banSuggestions = (window._matchups?.banSuggestions ?? []).filter((b) => !banned.has(b.champion));

  const iconRow = (names) =>
    names.length ? names.map((n) => champIcon(n, 28)).join("") : `<span class="muted">none yet</span>`;

  const enemyRows = state.enemyPicks
    .map((id) => {
      const name = championName(id);
      const h = matchupHistory(name);
      const hist = h.laneGames
        ? `your lane record: <b>${h.laneRecord}</b>${h.avgCsDiff != null ? ` · CS@14 ${h.avgCsDiff > 0 ? "+" : ""}${h.avgCsDiff}` : ""}`
        : h.faced
          ? `faced ${h.faced}× before: ${h.facedRecord}`
          : `<span class="muted">no history</span>`;
      return `<div class="live-row">${champIcon(name, 32)}<div class="live-champ">${name}</div><div class="live-hist">${hist}</div></div>`;
    })
    .join("");

  maybeAutoAdvise(draft);

  out.innerHTML = `
    <div class="cs-grid">
      <div>
        <h3 class="live-team">Bans so far</h3>
        <div class="cs-bans">${iconRow(draft.allyBans)}<span class="muted"> vs </span>${iconRow(draft.enemyBans)}</div>
        ${banSuggestions.length ? `<h3 class="live-team">Still worth banning</h3>
          <div class="ban-chips">${banSuggestions.slice(0, 3).map((b) => `<span class="ban-chip">${champIcon(b.champion, 20)} ${b.champion} <span class="muted">${b.wins}W–${b.losses}L</span></span>`).join("")}</div>` : ""}
      </div>
      <div>
        <h3 class="live-team">Enemy picks revealed</h3>
        ${enemyRows || `<p class="muted">Nothing locked yet.</p>`}
      </div>
    </div>`;
}

// Auto-advice: re-runs when the draft materially changes, with a cooldown and
// a per-draft cap so a 3-second poll can't spam the API.
let lastAdvisedSignature = null;
let lastAdviseAt = 0;
let adviseCount = 0;
let advising = false;
const ADVISE_COOLDOWN_MS = 15000;
const MAX_ADVICE_PER_DRAFT = 4;

function draftSignature(draft) {
  return JSON.stringify([draft.enemyPicks, draft.allyBans, draft.enemyBans, draft.myPickOrIntent]);
}

function maybeAutoAdvise(draft) {
  if (!$("#cs-auto").checked || advising) return;
  // Nothing revealed yet — advice would be generic. Wait for a pick or ban.
  if (!draft.enemyPicks.length && !draft.allyBans.length && !draft.enemyBans.length) return;
  const sig = draftSignature(draft);
  if (sig === lastAdvisedSignature) return;
  if (Date.now() - lastAdviseAt < ADVISE_COOLDOWN_MS) return;
  if (adviseCount >= MAX_ADVICE_PER_DRAFT) return;
  lastAdvisedSignature = sig;
  lastAdviseAt = Date.now();
  adviseCount += 1;
  runDraftAdvice(true);
}

async function pollChampSelect() {
  try {
    await loadChampionMap();
    const state = await (await fetch("/api/champselect")).json();
    if (state.status !== "in_champselect") {
      // reset so the next draft starts fresh
      lastAdvisedSignature = null;
      adviseCount = 0;
    }
    renderChampSelect(state);
  } catch {}
}

// Lightweight background poll purely to light up the sidebar dot when a draft
// starts. Hits the local League client only — no Riot API cost.
async function pollLiveIndicator() {
  try {
    const state = await (await fetch("/api/champselect")).json();
    $("#live-dot").classList.toggle("hidden", state.status !== "in_champselect");
  } catch {
    $("#live-dot").classList.add("hidden");
  }
}
setInterval(pollLiveIndicator, 20000);

function startChampSelectPolling() {
  if (csTimer) return;
  pollChampSelect();
  csTimer = setInterval(pollChampSelect, 3000);
}
function stopChampSelectPolling() {
  clearInterval(csTimer);
  csTimer = null;
}

document.querySelectorAll(".tab").forEach((btn) =>
  btn.addEventListener("click", () => {
    btn.dataset.tab === "live" ? startChampSelectPolling() : stopChampSelectPolling();
    if (btn.dataset.tab === "map") loadMap();
  })
);

/** onEvent, when given, receives every parsed SSE payload (tool notices etc.). */
async function streamSse(url, body, onText, onEvent) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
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
      onEvent?.(parsed);
      if (parsed.text) onText(parsed.text);
    }
  }
}

async function runDraftAdvice(auto = false) {
  if (advising || !csDraft) return;
  advising = true;
  const btn = $("#cs-advice-btn");
  const out = $("#cs-advice");
  btn.disabled = true;
  btn.textContent = auto ? "Auto-reading draft…" : "Reading draft…";
  let buffer = "";
  try {
    await streamSse("/api/champselect/advice", { draft: csDraft }, (delta) => {
      buffer += delta;
      out.innerHTML =
        `<div class="advice-stamp muted">${auto ? "Auto" : "Manual"} · ${new Date().toLocaleTimeString()}</div>` +
        renderMarkdown(buffer);
    });
  } catch (err) {
    out.innerHTML = `<p style="color:var(--critical)">${err.message}</p>`;
  } finally {
    advising = false;
    btn.disabled = false;
    btn.textContent = "Coach the draft";
  }
}

$("#cs-advice-btn").addEventListener("click", () => {
  lastAdviseAt = Date.now();
  lastAdvisedSignature = csDraft ? draftSignature(csDraft) : null;
  runDraftAdvice(false);
});

// --- live game scout --------------------------------------------------------
function matchupHistory(champName) {
  const lane = allGames.filter((g) => g.opponentChampion === champName);
  const anywhere = allGames.filter((g) => (g.enemyChampions ?? []).includes(champName));
  const record = (list) => `${list.filter((g) => g.win).length}W–${list.filter((g) => !g.win).length}L`;
  const csDiff = lane.map((g) => g.csDiffAt14).filter((v) => v != null);
  const avgDiff = csDiff.length ? (csDiff.reduce((s, v) => s + v, 0) / csDiff.length).toFixed(0) : null;
  return { laneGames: lane.length, laneRecord: record(lane), avgCsDiff: avgDiff, faced: anywhere.length, facedRecord: record(anywhere) };
}

function rankText(solo) {
  if (!solo) return "Unranked";
  const wr = solo.wins + solo.losses ? Math.round((solo.wins / (solo.wins + solo.losses)) * 100) : 0;
  return `${solo.tier} ${solo.rank} · ${solo.leaguePoints} LP · ${wr}% WR`;
}

$("#live-btn").addEventListener("click", async () => {
  const btn = $("#live-btn");
  const out = $("#live-output");
  btn.disabled = true;
  btn.textContent = "Scanning…";
  out.innerHTML = `<p class="muted">Looking for a live game and pulling everyone's ranks (~15s)…</p>`;
  try {
    await loadChampionMap();
    const live = await (await fetch("/api/live?scout=1")).json();
    if (live.error) throw new Error(live.error);
    if (!live.inGame) {
      out.innerHTML = `<p class="muted">You're not in a game right now. Hit scan during loading screen — by the time you're on the rift, the scout is ready.</p>`;
      return;
    }
    const myTeam = live.participants.find((p) => p.puuid === live.me)?.teamId;
    const side = (teamId, title) => {
      const players = live.participants.filter((p) => p.teamId === teamId);
      const rows = players
        .map((p) => {
          const name = champById[p.championId] ?? `#${p.championId}`;
          const isMe = p.puuid === live.me;
          const isEnemy = teamId !== myTeam;
          const h = isEnemy ? matchupHistory(name) : null;
          const hist = h
            ? h.laneGames
              ? `lane: ${h.laneRecord}${h.avgCsDiff != null ? ` · CS@14 ${h.avgCsDiff > 0 ? "+" : ""}${h.avgCsDiff}` : ""}`
              : h.faced
                ? `faced ${h.faced}×: ${h.facedRecord}`
                : `<span class="muted">no history</span>`
            : "";
          return `<div class="live-row ${isMe ? "me" : ""}">
            ${champIcon(name, 36)}
            <div class="live-champ">${name}${isMe ? " <span class='muted'>(you)</span>" : ""}</div>
            <div class="live-rank">${rankText(p.solo)}</div>
            <div class="live-hist">${hist}</div>
          </div>`;
        })
        .join("");
      return `<h3 class="live-team">${title}</h3>${rows}`;
    };
    out.innerHTML =
      side(myTeam, "Your team") + side(myTeam === 100 ? 200 : 100, "Enemy team");
  } catch (err) {
    out.innerHTML = `<p style="color:var(--critical)">${err.message}</p>`;
  } finally {
    btn.disabled = false;
    btn.textContent = "Scan for live game";
  }
});

// --- LP history -------------------------------------------------------------
async function loadLpChart() {
  try {
    const { history } = await (await fetch("/api/rank-history")).json();
    const points = history.map((s) => ({
      value: absLp(s),
      s,
    }));
    lineChart($("#chart-lp"), points, {
      tooltipFor: (p) =>
        `<b>${p.s.tier} ${p.s.division} · ${p.s.lp} LP</b>${new Date(p.s.at).toLocaleString()} · ${p.s.wins}W ${p.s.losses}L`,
    });
  } catch {}
}

// --- coach focus ----------------------------------------------------------
function fmtTarget(f) {
  return `${f.direction === "at_most" ? "≤" : "≥"} ${f.target}${f.unit}`;
}

function renderFocus(focus) {
  const list = $("#focus-list");
  const clearBtn = $("#focus-clear");
  const genBtn = $("#focus-generate");
  if (!focus) {
    list.innerHTML = `<p class="muted">No focus set yet. Generate goals from your current stats — then go play, and this panel tracks whether each game hit them.</p>`;
    clearBtn.classList.add("hidden");
    genBtn.textContent = "Set focus goals";
    return;
  }
  clearBtn.classList.remove("hidden");
  genBtn.textContent = "Regenerate";
  const since = new Date(focus.createdAt).toLocaleDateString();
  const scope = focus.role ? `${roleName(focus.role)} game` : "game";
  $("#focus-sub").textContent =
    focus.source === "coach-report"
      ? `From your coaching report, set ${since} — every ${scope} since is scored automatically.`
      : `Set ${since} — every ${scope} played since then is scored against each goal.`;

  list.innerHTML = focus.focuses
    .map((f) => {
      const played = f.gamesSince.length;
      const dots = f.gamesSince
        .slice(0, 15)
        .map(
          (g) =>
            `<span class="dot ${g.hit ? "hit" : g.hit === false ? "miss" : ""}"
               title="${g.champion} (${g.win ? "W" : "L"}): ${g.value ?? "–"}"></span>`
        )
        .join("");
      const trend =
        f.currentAvg == null
          ? `<span class="muted">no games yet</span>`
          : `${f.baseline ?? "–"} → <b>${f.currentAvg}</b>${f.unit} · hit ${f.hitRate}% of ${played}`;
      return `<div class="focus-item">
        <div class="focus-main">
          <div class="focus-label">${f.label} <span class="focus-target">${f.metricLabel} ${fmtTarget(f)}</span></div>
          <div class="focus-rationale muted">${f.rationale}</div>
        </div>
        <div class="focus-progress">
          <div class="dots">${dots}</div>
          <div class="focus-trend">${trend}</div>
        </div>
      </div>`;
    })
    .join("");
}

async function loadFocusPanel() {
  try {
    const { focus } = await (await fetch("/api/focus")).json();
    renderFocus(focus);
  } catch {
    renderFocus(null);
  }
}

$("#focus-generate").addEventListener("click", async () => {
  const btn = $("#focus-generate");
  btn.disabled = true;
  btn.textContent = "Analyzing…";
  try {
    const res = await fetch("/api/focus/generate", { method: "POST" });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || "Failed to generate focus");
    renderFocus(body.focus);
  } catch (err) {
    $("#focus-list").innerHTML = `<p style="color:var(--critical)">${err.message}</p>`;
  } finally {
    btn.disabled = false;
    if (btn.textContent === "Analyzing…") btn.textContent = "Set focus goals";
  }
});

$("#focus-clear").addEventListener("click", async () => {
  await fetch("/api/focus", { method: "DELETE" });
  $("#focus-sub").textContent =
    "Measurable goals for your next games — every game you play is scored against them.";
  renderFocus(null);
});

// --- coach ----------------------------------------------------------------
function relTime(ts) {
  const mins = Math.round((Date.now() - ts) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

function showCoachReport(text, createdAt, tracked = false) {
  $("#coach-output").innerHTML =
    (createdAt ? `<div class="report-stamp muted">Generated ${relTime(createdAt)}</div>` : "") +
    (tracked
      ? `<div class="tracked-note">✓ Action items are tracked on the Overview tab — every game you play is scored against them automatically.</div>`
      : "") +
    renderMarkdown(text);
  $("#coach-btn").textContent = createdAt ? "Regenerate" : "Coach me";
}

// Saved reports are restored on load — reopening the app shouldn't cost an API call.
async function loadSavedCoachReport() {
  try {
    const { report } = await (await fetch("/api/reports/season")).json();
    if (report) showCoachReport(report.text, report.createdAt);
  } catch {}
}

$("#coach-btn").addEventListener("click", async () => {
  const btn = $("#coach-btn");
  const out = $("#coach-output");
  btn.disabled = true;
  btn.textContent = "Thinking…";
  out.innerHTML = "<p class='muted'>Analyzing your last 30 ranked games…</p>";
  let buffer = "";
  let savedAt = null;
  let tracked = false;
  let note = null;
  try {
    const res = await fetch("/api/coach", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ count: 30 }),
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
        if (parsed.saved) savedAt = parsed.saved.createdAt;
        // The server turns the report's action items into tracked goals.
        if (parsed.focus) {
          renderFocus(parsed.focus);
          tracked = true;
        }
        if (parsed.note) note = parsed.note;
        buffer += parsed.text ?? "";
        if (parsed.text) out.innerHTML = renderMarkdown(buffer);
      }
    }
    showCoachReport(buffer, savedAt, tracked);
    if (note) out.insertAdjacentHTML("beforeend", `<p class="muted">${note}</p>`);
  } catch (err) {
    out.innerHTML = `<p style="color:var(--critical)">${err.message}</p>`;
  } finally {
    btn.disabled = false;
    if (btn.textContent === "Thinking…") btn.textContent = "Coach me";
  }
});

// --- chat with the coach ----------------------------------------------------
const TOOL_LABELS = {
  list_games: "searching your games",
  get_game_detail: "pulling up that game's timeline",
  get_matchup: "checking your matchup record",
  get_position_stats: "mapping where you die",
  get_metric_history: "tracking that stat over time",
  get_benchmark_and_goals: "comparing to Challenger and your goals",
};

let chatBusy = false;

function chatBubble(role, html, cls = "") {
  const el = document.createElement("div");
  el.className = `bubble ${role} ${cls}`;
  el.innerHTML = html;
  $("#chat-log").append(el);
  $("#chat-log").scrollTop = $("#chat-log").scrollHeight;
  return el;
}

async function loadChatHistory() {
  try {
    const { messages } = await (await fetch("/api/chat")).json();
    $("#chat-log").innerHTML = "";
    for (const m of messages) {
      chatBubble(m.role === "user" ? "user" : "coach", m.role === "user" ? escapeHtml(m.text) : renderMarkdown(m.text));
    }
    $("#chat-suggestions").classList.toggle("hidden", messages.length > 0);
  } catch {}
}

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function sendChat(message) {
  if (chatBusy || !message.trim()) return;
  chatBusy = true;
  $("#chat-send").disabled = true;
  $("#chat-suggestions").classList.add("hidden");
  chatBubble("user", escapeHtml(message));

  const bubble = chatBubble("coach", `<span class="thinking">Thinking…</span>`);
  let buffer = "";
  let toolNote = "";
  try {
    await streamSse("/api/chat", { message }, () => {}, (parsed) => {
      if (parsed.tool) {
        toolNote = `<div class="tool-note">↻ ${TOOL_LABELS[parsed.tool] ?? parsed.tool}…</div>`;
        // A tool call splits the reply; without a break the preamble runs
        // straight into the answer that follows it.
        if (buffer && !buffer.endsWith("\n\n")) buffer += "\n\n";
        else if (!buffer) bubble.innerHTML = toolNote;
      }
      if (parsed.text) {
        buffer += parsed.text;
        bubble.innerHTML = toolNote + renderMarkdown(buffer);
        $("#chat-log").scrollTop = $("#chat-log").scrollHeight;
      }
    });
    if (!buffer) bubble.innerHTML = `<span class="muted">No reply.</span>`;
  } catch (err) {
    bubble.innerHTML = `<span style="color:var(--critical)">${err.message}</span>`;
  } finally {
    chatBusy = false;
    $("#chat-send").disabled = false;
    $("#chat-input").focus();
  }
}

$("#chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#chat-input");
  const msg = input.value;
  input.value = "";
  input.style.height = "auto";
  sendChat(msg);
});

$("#chat-input").addEventListener("input", (e) => {
  e.target.style.height = "auto";
  e.target.style.height = Math.min(e.target.scrollHeight, 160) + "px";
});

$("#chat-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("#chat-form").requestSubmit();
  }
});

document.querySelectorAll("#chat-suggestions .chip").forEach((chip) =>
  chip.addEventListener("click", () => sendChat(chip.textContent))
);

$("#chat-clear").addEventListener("click", async () => {
  await fetch("/api/chat", { method: "DELETE" });
  $("#chat-log").innerHTML = "";
  $("#chat-suggestions").classList.remove("hidden");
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

  if (!config.anthropicKeySet) $("#focus-generate").classList.add("hidden");

  try {
    const [, summoner, matches] = await Promise.all([
      loadDdragonVersion(),
      fetch("/api/summoner").then((r) => r.json()),
      fetch("/api/matches?count=40").then(async (r) => {
        if (!r.ok) throw new Error((await r.json()).error || "Failed to load matches");
        return r.json();
      }),
    ]);

    const solo = summoner.entries?.find?.((e) => e.queueType === "RANKED_SOLO_5x5");
    const rankText = solo
      ? `${solo.tier} ${solo.rank} · ${solo.leaguePoints} LP`
      : "Unranked";
    $("#rank-badge").textContent = rankText;

    allGames = matches.games;
    matchData = matches;
    currentRole = matches.primaryRole;
    renderRoleView();
    renderMatches(matches.games);
    loadFocusPanel();
    loadSavedCoachReport();
    loadChatHistory();
    loadLpChart();
    loadMatchups();
    loadGoal();
    pollLiveIndicator();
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
