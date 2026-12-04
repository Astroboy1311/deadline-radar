"use strict";
(() => {
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

  const LANES = [
    { id: "page", label: "Page", color: "var(--lane-page)", hex: "#7c5cff" },
    { id: "server", label: "Server", color: "var(--lane-server)", hex: "#2f6bff" },
    { id: "database", label: "Database", color: "var(--lane-database)", hex: "#d48806" },
    { id: "outside", label: "Outside services", color: "var(--lane-outside)", hex: "#e0457b" },
  ];
  const ICON = { idle: "", started: "●", succeeded: "✓", retrying: "↻", fallback: "⤳", failed: "✕", skipped: "–", restored: "⟲" };
  const STATUS_WORD = { started: "running", succeeded: "done", retrying: "retrying", fallback: "fallback", failed: "failed", skipped: "skipped", restored: "restored" };
  const DAY_FIRST = new Set(["GB", "IE", "AU", "NZ", "DE", "FR", "ES", "IT", "NL", "SE", "BR", "ZA", "SG", "MX"]);

  let META = null;
  let NODES = []; // [{id,label,lane,what}]
  let events = []; // events of the run on screen
  let state = {}; // per step
  let runState = { id: null, status: "idle", started: null };
  let currentRun = null; // { id, status, tasks, summary }
  let selected = null;
  let replay = { timer: null, idx: 0, playing: false };
  let dayFirstTouched = false;
  let savedFilter = "open";
  let planSort = "priority";

  // ---------------- Formatting ----------------
  function fmtMs(ms) {
    if (ms == null || isNaN(ms)) return "";
    if (ms < 1) return `${ms.toFixed(2)} ms`;
    if (ms < 10) return `${ms.toFixed(1)} ms`;
    if (ms < 1000) return `${Math.round(ms)} ms`;
    return `${(ms / 1000).toFixed(2)} s`;
  }
  const dateObj = (iso) => new Date(iso + "T00:00:00");
  const fmtDate = (iso) => dateObj(iso).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: dateObj(iso).getFullYear() !== new Date().getFullYear() ? "numeric" : undefined });
  function relDays(iso) {
    const n = Math.round((dateObj(iso) - dateObj(localToday())) / 86400000);
    if (n === 0) return "today";
    if (n === 1) return "tomorrow";
    if (n === -1) return "yesterday";
    if (n < 0) return `${-n} days ago`;
    if (n < 14) return `in ${n} days`;
    return `in ${Math.round(n / 7)} weeks`;
  }
  function fmtTime(t) {
    if (!t) return "";
    const [h, m] = t.split(":").map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  function ago(ts) {
    const s = (Date.now() - new Date(ts).getTime()) / 1000;
    if (s < 60) return "just now";
    if (s < 3600) return `${Math.floor(s / 60)} min ago`;
    if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }

  // ---------------- Diagram ----------------
  const W = 760, TOP = 50, ROW = 58, BOX_W = 164, BOX_H = 42;
  const laneX = (lane) => LANES.findIndex((l) => l.id === lane) * (W / 4) + W / 8;
  const rowY = (i) => TOP + i * ROW + 8;

  function buildDiagram() {
    const H = TOP + NODES.length * ROW + 12;
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Run diagram">`;
    LANES.forEach((l, i) => {
      svg += `<rect class="lane-bg" x="${i * (W / 4) + 4}" y="4" width="${W / 4 - 8}" height="${H - 8}" fill="${l.hex}" fill-opacity="0.045" stroke="${l.hex}" stroke-opacity="0.14"/>`;
      svg += `<circle cx="${i * (W / 4) + 22}" cy="26" r="4.5" fill="${l.hex}"/><text class="lane-title" x="${i * (W / 4) + 32}" y="30" fill="${l.hex}">${l.label}</text>`;
    });
    for (let i = 0; i < NODES.length - 1; i++) {
      const a = NODES[i], b = NODES[i + 1];
      const x1 = laneX(a.lane), y1 = rowY(i) + BOX_H, x2 = laneX(b.lane), y2 = rowY(i + 1);
      const ym = (y1 + y2) / 2;
      svg += `<path class="edge" id="edge-${i}" d="M${x1} ${y1} V${ym} H${x2} V${y2 - 3}" marker-end="url(#arrow)"/>`;
    }
    svg += `<defs><marker id="arrow" viewBox="0 0 8 8" refX="6" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 L8 4 L0 8 z" fill="#9aa4b6"/></marker></defs>`;
    NODES.forEach((n, i) => {
      const x = laneX(n.lane) - BOX_W / 2, y = rowY(i);
      svg += `<g class="node" id="node-${n.id}" data-step="${n.id}" tabindex="0" role="button" aria-label="${esc(n.label)}">
        <rect class="pulse" x="${x - 3}" y="${y - 3}" width="${BOX_W + 6}" height="${BOX_H + 6}" rx="12" style="transform-origin:${x + BOX_W / 2}px ${y + BOX_H / 2}px"/>
        <rect class="box" x="${x}" y="${y}" width="${BOX_W}" height="${BOX_H}" rx="10"/>
        <text class="icon" x="${x + 12}" y="${y + 18}"></text>
        <text class="label" x="${x + 28}" y="${y + 18}">${esc(n.label)}</text>
        <text class="meta" x="${x + 28}" y="${y + 33}">${n.id === "run" ? "" : "waiting"}</text>
        <g class="att" style="display:none"><rect x="${x + BOX_W - 24}" y="${y - 8}" width="30" height="16" rx="8" fill="#f79009"/><text class="attempt-badge" x="${x + BOX_W - 9}" y="${y + 3.5}" text-anchor="middle"></text></g>
      </g>`;
    });
    svg += "</svg>";
    $("#diagram").innerHTML = svg;
    $("#step-list").innerHTML = NODES.map((n) => {
      const lane = LANES.find((l) => l.id === n.lane);
      return `<li class="step-item" id="li-${n.id}" data-step="${n.id}" tabindex="0"><span class="ico"></span>
        <span><span class="t"><span class="lane-chip" style="background:${lane.hex}">${lane.label}</span>${esc(n.label)}</span><span class="s"></span></span><span class="ms"></span></li>`;
    }).join("");
    document.querySelectorAll("[data-step]").forEach((el) => {
      el.addEventListener("click", () => select(el.dataset.step));
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(el.dataset.step); } });
    });
  }

  function resetStates() {
    state = {};
    for (const n of NODES) state[n.id] = { status: "idle", attempts: 0, history: [] };
    runState = { id: currentRun?.id || null, status: "idle", started: null };
  }

  function applyEvent(evt) {
    if (evt.step === "run") {
      const s = state.run;
      s.history.push(evt);
      if (evt.status === "started" || evt.status === "resumed") {
        runState.status = "running";
        runState.started = runState.started || evt.at;
        s.status = evt.status === "resumed" ? "restored" : "succeeded";
        s.meta = evt.status === "resumed" ? `resumed at ${evt.detail.from}` : "request sent";
      } else if (evt.status === "failed") {
        runState.status = "failed";
        runState.failedStep = evt.detail.failedStep;
        runState.error = evt.detail.error;
      } else if (evt.status === "succeeded") runState.status = "succeeded";
      return;
    }
    const s = state[evt.step];
    if (!s) return;
    s.history.push(evt);
    const d = evt.detail || {};
    if (evt.status === "started") {
      s.status = "started";
      s.attempts = d.attempt || 1;
    } else {
      s.status = evt.status;
      if (d.durationMs != null) s.durationMs = d.durationMs;
      s.summary = d.summary || d.error || (evt.status === "restored" ? "from checkpoint" : s.summary);
      if (d.error) s.error = d.error;
    }
  }

  function metaFor(s) {
    switch (s.status) {
      case "idle": return "waiting";
      case "started": return s.attempts > 1 ? `attempt ${s.attempts}…` : "running…";
      case "succeeded": return fmtMs(s.durationMs);
      case "retrying": return `failed, retrying · ${fmtMs(s.durationMs)}`;
      case "fallback": return `fallback used · ${fmtMs(s.durationMs)}`;
      case "failed": return `failed · ${fmtMs(s.durationMs)}`;
      case "skipped": return "skipped";
      case "restored": return "from checkpoint";
      default: return "";
    }
  }

  function render() {
    NODES.forEach((n, i) => {
      const s = state[n.id];
      const g = document.getElementById(`node-${n.id}`);
      g.setAttribute("class", `node ${s.status}${selected === n.id ? " sel" : ""}`);
      g.querySelector(".icon").textContent = ICON[s.status] || "";
      g.querySelector(".icon").setAttribute("fill", { succeeded: "#12b76a", started: "#2f6bff", retrying: "#f79009", fallback: "#ef6820", failed: "#f04438", skipped: "#98a2b3", restored: "#0ba5ec" }[s.status] || "#98a2b3");
      const meta = n.id === "run" ? (s.meta || (runState.status === "idle" ? "" : "")) : metaFor(s);
      g.querySelector(".meta").textContent = meta;
      const att = g.querySelector(".att");
      const tries = Math.max(s.attempts, s.history.filter((e) => e.status === "started").length);
      if (tries > 1) { att.style.display = ""; att.querySelector("text").textContent = `×${tries}`; } else att.style.display = "none";
      if (i > 0) {
        const edge = document.getElementById(`edge-${i - 1}`);
        edge.setAttribute("class", `edge${s.status === "started" ? " active" : s.status !== "idle" ? " done" : ""}`);
      }
      const li = document.getElementById(`li-${n.id}`);
      li.className = `step-item ${s.status}${selected === n.id ? " sel" : ""}`;
      li.querySelector(".ico").textContent = ICON[s.status] || i + (NODES[0].id === "run" ? 0 : 1);
      li.querySelector(".s").textContent = n.id === "run" ? (s.meta || "") : (s.summary || (s.status === "idle" ? n.what : metaFor(s)));
      li.querySelector(".ms").textContent = s.durationMs != null && n.id !== "run" ? fmtMs(s.durationMs) : "";
    });
    const pill = $("#run-status");
    const total = events.length ? fmtMs(new Date(events[events.length - 1].at) - new Date(events[0].at)) : "";
    pill.className = `run-status ${runState.status}`;
    pill.textContent = {
      idle: "Waiting for a run",
      running: replay.playing ? "Replaying…" : "Running…",
      succeeded: `Done · ${total}`,
      failed: `Failed at ${labelOf(runState.failedStep)}`,
    }[runState.status] || runState.status;
    if (selected) renderDetail(selected);
  }

  const labelOf = (id) => (NODES.find((n) => n.id === id) || {}).label || id;

  function select(id) {
    selected = selected === id ? null : id;
    render();
    if (!selected) $("#detail").innerHTML = `<p class="muted">Click any step to see what it did.</p>`;
  }

  function renderDetail(id) {
    const n = NODES.find((x) => x.id === id);
    const s = state[id];
    const lane = LANES.find((l) => l.id === n.lane);
    const t0 = events.length ? new Date(events[0].at).getTime() : 0;
    const rows = s.history.map((e) => {
      const d = e.detail || {};
      const bits = [`+${Math.max(0, new Date(e.at).getTime() - t0)} ms`, `<span class="pill ${esc(e.status === "resumed" ? "restored" : e.status)}">${esc(STATUS_WORD[e.status] || e.status)}</span>`];
      if (d.attempt) bits.push(`attempt ${d.attempt}`);
      if (d.durationMs != null) bits.push(fmtMs(d.durationMs));
      if (d.backoffMs) bits.push(`backing off ${d.backoffMs} ms`);
      if (d.error) bits.push(`<span style="color:#b42318">${esc(d.error)}</span>`);
      if (d.summary) bits.push(esc(d.summary));
      if (d.from) bits.push(`resuming from ${esc(labelOf(d.from))}`);
      if (d.failedStep) bits.push(`failed at ${esc(labelOf(d.failedStep))}`);
      return `<li>${bits.join(" · ")}</li>`;
    }).join("");
    $("#detail").innerHTML = `<h4><span class="lane-chip" style="background:${lane.hex}">${lane.label}</span>${esc(n.label)} ${s.status !== "idle" ? `<span class="pill ${s.status}">${esc(STATUS_WORD[s.status] || s.status)}</span>` : ""}</h4>
      <p class="what">${esc(n.what)}</p>${rows ? `<ul class="attempts">${rows}</ul>` : `<p class="muted">No events yet.</p>`}`;
  }

  function renderLog() {
    const t0 = events.length ? new Date(events[0].at).getTime() : 0;
    $("#log-count").textContent = events.length ? `(${events.length} events)` : "";
    $("#log-body").innerHTML = events.map((e) => {
      const d = e.detail || {};
      const txt = [d.attempt && `attempt ${d.attempt}`, d.durationMs != null && fmtMs(d.durationMs), d.backoffMs && `backoff ${d.backoffMs} ms`, d.error, d.summary, d.from && `from ${d.from}`].filter(Boolean).join(" · ");
      return `<tr><td>${new Date(e.at).getTime() - t0}</td><td>${esc(e.step)}</td><td>${esc(e.status)}</td><td>${esc(txt)}</td></tr>`;
    }).join("");
  }

  // ---------------- Running ----------------
  function chaos() {
    return { flaky: $("#chaos-flaky").checked, outage: $("#chaos-outage").checked, crash: $("#chaos-crash").checked };
  }

  function setBusy(b) {
    $("#run").disabled = b;
    $("#run").classList.toggle("busy", b);
    $("#run .run-label").textContent = b ? "Scanning…" : "Scan & plan";
    $("#resume").disabled = b;
    $("#replay").disabled = b || !events.length;
  }

  async function startRun() {
    const text = $("#text").value.trim();
    $("#input-error").textContent = "";
    if (!text) { $("#input-error").textContent = "Paste some text first, or try a sample above."; $("#text").focus(); return; }
    stopReplay();
    events = [];
    currentRun = null;
    resetStates();
    selected = null;
    render();
    renderLog();
    $("#resume").hidden = true;
    $("#ics").hidden = true;
    setBusy(true);
    $("#work").scrollIntoView({ behavior: "smooth", block: "start" });
    await streamRequest("/api/runs", { text, country: $("#country").value, today: localToday(), dayFirst: $("#dayfirst").value === "1", chaos: chaos() });
  }

  async function resumeRun() {
    if (!currentRun?.id) return;
    stopReplay();
    // Show the whole history so far, then stream the resumed part on top of it.
    const full = await (await fetch(`/api/runs/${currentRun.id}`)).json();
    events = full.events;
    resetStates();
    events.forEach(applyEvent);
    render();
    setBusy(true);
    $("#resume").hidden = true;
    await streamRequest(`/api/runs/${currentRun.id}/resume`, {});
  }

  async function streamRequest(url, body) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!res.ok || !res.body) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.error || `The server answered ${res.status}.`);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (line.trim()) handle(JSON.parse(line));
        }
      }
    } catch (err) {
      $("#input-error").textContent = `${err.message || "Connection lost."} If a run started, it's saved under Recent runs and can be resumed.`;
    } finally {
      setBusy(false);
      refreshSaved();
      refreshRuns();
    }
  }

  function handle(msg) {
    if (msg.type === "event") {
      events.push(msg);
      if (!currentRun || currentRun.id !== msg.run_id) currentRun = { ...(currentRun || {}), id: msg.run_id };
      applyEvent(msg);
      render();
      renderLog();
    } else if (msg.type === "result") {
      currentRun = { id: msg.run_id, status: "succeeded", tasks: msg.tasks, summary: msg.summary };
      renderPlan();
    } else if (msg.type === "done") {
      if (msg.status === "failed") {
        if (msg.runId) {
          currentRun = { id: msg.runId, status: "failed" };
          $("#resume").hidden = false;
          select(msg.failedStep);
        } else {
          $("#input-error").textContent = msg.error;
        }
      } else {
        $("#replay").classList.add("nudge");
      }
      if (msg.runId) history.replaceState(null, "", `#run=${msg.runId}`);
      updateReplayControls();
    } else if (msg.type === "error") {
      $("#input-error").textContent = msg.error;
    }
  }

  // ---------------- Replay ----------------
  function updateReplayControls() {
    const has = events.length > 0;
    $("#replay").disabled = !has;
    $("#stepfwd").disabled = !has;
    $("#scrub").disabled = !has;
    $("#scrub").max = events.length;
    $("#scrub").value = replay.playing ? replay.idx : events.length;
    $("#replay").textContent = replay.playing ? "⏸ Pause" : "▶ Replay";
  }

  function stopReplay() {
    clearTimeout(replay.timer);
    replay.playing = false;
    updateReplayControls();
  }

  function seek(n) {
    resetStates();
    for (let i = 0; i < n; i++) applyEvent(events[i]);
    replay.idx = n;
    render();
  }

  function delayBetween(a, b) {
    const gap = new Date(b.at) - new Date(a.at);
    const speed = $("#speed").value;
    if (speed === "real") return Math.min(gap, 3000);
    const base = Number(speed);
    // Real gaps longer than the base pace (backoffs, slow services) are shown at true length;
    // long human pauses before a Resume are compressed.
    return gap > 3000 ? base * 2 : Math.max(base, gap);
  }

  function tick() {
    if (replay.idx >= events.length) { stopReplay(); render(); return; }
    applyEvent(events[replay.idx]);
    replay.idx++;
    render();
    $("#scrub").value = replay.idx;
    if (replay.idx >= events.length) { stopReplay(); render(); return; }
    replay.timer = setTimeout(tick, delayBetween(events[replay.idx - 1], events[replay.idx]));
  }

  function toggleReplay() {
    $("#replay").classList.remove("nudge");
    if (replay.playing) { stopReplay(); render(); return; }
    if (replay.idx >= events.length || replay.idx === 0) seek(0);
    replay.playing = true;
    updateReplayControls();
    render();
    tick();
  }

  // ---------------- Plan ----------------
  function renderPlan() {
    const tasks = (currentRun && currentRun.tasks) || [];
    if (!currentRun || !tasks.length) {
      $("#stats").innerHTML = "";
      $("#plan-body").innerHTML = `<p class="empty">${currentRun && currentRun.status === "succeeded" ? "No dates or action items found in that text. Try one of the samples to see what DeadlineRadar picks up." : "Run a scan to see your plan here."}</p>`;
      $("#ics").hidden = true;
      return;
    }
    const upcoming = tasks.filter((t) => t.due_date && t.days_left >= 0).sort((a, b) => a.due_date.localeCompare(b.due_date));
    const flagged = tasks.filter((t) => t.flags.some((f) => ["holiday", "crunch", "tight", "weekend"].includes(f.kind))).length;
    const next = upcoming[0];
    $("#stats").innerHTML = [
      [tasks.length, `item${tasks.length === 1 ? "" : "s"} found`],
      [tasks.filter((t) => t.priority === "high").length, "high priority"],
      [next ? relDays(next.due_date).replace(/^in /, "") : "–", next ? `until “${next.title.slice(0, 28)}${next.title.length > 28 ? "…" : ""}”` : "no upcoming dates"],
      [flagged, "need attention"],
    ].map(([b, s]) => `<div class="stat"><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join("");

    const sorted = [...tasks];
    if (planSort === "date") sorted.sort((a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999"));
    const src = currentRun.summary || {};
    $("#plan-body").innerHTML = `
      <div class="plan-tools" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
        <div class="filters" role="tablist" aria-label="Sort plan">
          <button type="button" role="tab" data-sort="priority" aria-selected="${planSort === "priority"}">By priority</button>
          <button type="button" role="tab" data-sort="date" aria-selected="${planSort === "date"}">By date</button>
        </div>
        <span class="muted small-text">${src.docType ? `Read as ${esc(src.docType.label.toLowerCase())} · ` : ""}holidays: ${esc({ live: "live data", cache: "cached data", "stale-cache": "stale cache (service was down)", none: "unavailable" }[src.holidaysSource] || "n/a")}${src.ai ? " · AI-polished" : ""}</span>
      </div>
      <div class="tasks">${sorted.map(taskCard).join("")}</div>`;
    document.querySelectorAll("[data-sort]").forEach((b) => b.addEventListener("click", () => { planSort = b.dataset.sort; renderPlan(); }));
    const ics = $("#ics");
    ics.href = `/api/runs/${currentRun.id}/calendar.ics`;
    ics.hidden = !upcoming.length;
  }

  function taskCard(t) {
    const passed = t.days_left !== null && t.days_left < 0;
    const sub = [
      `<span class="cat">${esc(t.category)}</span>`,
      t.owner && `👤 ${esc(t.owner)}`,
      t.due_time && `🕑 ${esc(fmtTime(t.due_time))}`,
      t.end_date && `through ${esc(fmtDate(t.end_date))}`,
      `<span title="Urgency score">${t.score}/100</span>`,
    ].filter(Boolean).join("");
    const flags = t.flags.map((f) => `<span class="flag ${esc(f.kind)}">${esc(f.text)}</span>`).join("");
    return `<article class="task ${t.priority}${passed ? " passed" : ""}">
      <span class="bar" aria-hidden="true"></span>
      <div>
        <h3><span class="sr-only">${t.priority} priority: </span>${esc(t.title)}</h3>
        <div class="sub">${sub}</div>
        ${t.first_step && !passed ? `<div class="first"><b>First step:</b> ${esc(t.first_step)}</div>` : ""}
        ${flags ? `<div class="flags">${flags}</div>` : ""}
      </div>
      <div class="due">${t.due_date
        ? `<div class="d">${esc(fmtDate(t.due_date))}</div><div class="rel">${esc(relDays(t.due_date))}</div>${t.start_by && !passed ? `<div class="start">Start ${esc(t.start_by === localToday() ? "today" : fmtDate(t.start_by))}</div>` : ""}`
        : `<div class="rel">no date</div>`}</div>
    </article>`;
  }

  // ---------------- Saved tasks & runs ----------------
  async function refreshSaved() {
    try {
      const rows = await (await fetch("/api/tasks")).json();
      const list = rows.filter((t) => savedFilter === "all" || (savedFilter === "done" ? t.done : !t.done));
      $("#saved-list").innerHTML = list.length ? list.map((t) => `<li class="${t.done ? "done" : ""}">
          <input type="checkbox" data-task="${t.id}" ${t.done ? "checked" : ""} aria-label="Mark “${esc(t.title)}” done">
          <span class="tt"><i class="dot ${esc(t.priority)}"></i>${esc(t.title)}</span>
          <span class="dd">${t.due_date ? esc(fmtDate(t.due_date)) : "no date"}</span></li>`).join("")
        : `<li class="muted" style="display:block">${savedFilter === "done" ? "Nothing ticked off yet." : "No saved tasks yet. Every run saves its plan here."}</li>`;
      document.querySelectorAll("[data-task]").forEach((cb) => cb.addEventListener("change", async () => {
        cb.closest("li").classList.toggle("done", cb.checked);
        await fetch(`/api/tasks/${cb.dataset.task}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ done: cb.checked }) });
        setTimeout(refreshSaved, 350);
      }));
    } catch { /* offline: keep the last list */ }
  }

  async function refreshRuns() {
    try {
      const rows = await (await fetch("/api/runs")).json();
      $("#runs-list").innerHTML = rows.length ? rows.map((r) => {
        const chaosOn = r.chaos ? Object.entries(r.chaos).filter(([, v]) => v).map(([k]) => k) : [];
        const icon = r.status === "succeeded" ? `<span style="color:var(--ok)">✓</span>` : r.status === "failed" ? `<span style="color:var(--fail)">✕</span>` : "•";
        return `<li><button type="button" data-run="${esc(r.id)}">${icon}<span class="pv">${esc(r.preview.replace(/\s+/g, " "))}${chaosOn.length ? `<span class="chaos-tag">⚡ ${esc(chaosOn.join(" + "))}</span>` : ""}</span><span class="when">${esc(ago(r.created_at))}</span></button></li>`;
      }).join("") : `<li class="muted">No runs yet.</li>`;
      document.querySelectorAll("[data-run]").forEach((b) => b.addEventListener("click", () => openRun(b.dataset.run, true)));
    } catch { /* ignore */ }
  }

  async function openRun(id, autoplay) {
    stopReplay();
    const res = await fetch(`/api/runs/${encodeURIComponent(id)}`);
    if (!res.ok) return;
    const run = await res.json();
    events = run.events;
    currentRun = { id: run.id, status: run.status, tasks: run.tasks, summary: run.summary };
    $("#text").value = run.input;
    updateCount();
    renderPlan();
    renderLog();
    $("#resume").hidden = run.status !== "failed";
    history.replaceState(null, "", `#run=${run.id}`);
    $("#work").scrollIntoView({ behavior: "smooth", block: "start" });
    if (autoplay) { seek(0); updateReplayControls(); toggleReplay(); }
    else { seek(events.length); updateReplayControls(); }
  }

  // ---------------- Setup ----------------
  function updateCount() {
    $("#charcount").textContent = `${$("#text").value.length.toLocaleString()} / 20,000`;
  }

  async function init() {
    META = await (await fetch("/api/meta")).json();
    NODES = [{ id: "run", label: "Paste & send", lane: "page", what: "Your browser sends the text and settings to the server and starts reading its live event stream." }, ...META.steps];
    $("#badges").innerHTML = `<span class="badge db"><i></i>${META.database === "postgres" ? "PostgreSQL" : "Embedded Postgres"}</span><span class="badge ${META.ai ? "" : "off"}"><i></i>AI ${META.ai ? "on" : "off"}</span>`;
    const region = (navigator.language.split("-")[1] || "US").toUpperCase();
    $("#country").innerHTML = META.countries.map((c) => `<option value="${c}">${new Intl.DisplayNames([navigator.language], { type: "region" }).of(c) || c}</option>`).join("");
    $("#country").value = META.countries.includes(region) ? region : "US";
    $("#dayfirst").value = DAY_FIRST.has($("#country").value) ? "1" : "0";
    $("#country").addEventListener("change", () => { if (!dayFirstTouched) $("#dayfirst").value = DAY_FIRST.has($("#country").value) ? "1" : "0"; });
    $("#dayfirst").addEventListener("change", () => { dayFirstTouched = true; });

    $("#samples").innerHTML = window.SAMPLES.map((s) => `<button type="button" class="chip" data-sample="${s.id}">${s.icon} ${esc(s.label)}</button>`).join("");
    document.querySelectorAll("[data-sample]").forEach((b) => b.addEventListener("click", () => {
      $("#text").value = window.SAMPLES.find((s) => s.id === b.dataset.sample).build(localToday(), { dayFirst: $("#dayfirst").value === "1" });
      updateCount();
      $("#input-error").textContent = "";
    }));
    $("#text").addEventListener("input", updateCount);
    $("#text").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) startRun(); });
    $("#clear").addEventListener("click", () => { $("#text").value = ""; updateCount(); $("#text").focus(); });
    $("#run").addEventListener("click", startRun);
    $("#resume").addEventListener("click", resumeRun);
    $("#replay").addEventListener("click", toggleReplay);
    $("#stepfwd").addEventListener("click", () => {
      stopReplay();
      if (replay.idx >= events.length) seek(0);
      applyEvent(events[replay.idx]);
      replay.idx++;
      render();
      $("#scrub").value = replay.idx;
    });
    $("#scrub").addEventListener("input", (e) => { stopReplay(); seek(Number(e.target.value)); });
    document.querySelectorAll("[data-filter]").forEach((b) => b.addEventListener("click", () => {
      savedFilter = b.dataset.filter;
      document.querySelectorAll("[data-filter]").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
      refreshSaved();
    }));

    buildDiagram();
    resetStates();
    render();
    refreshSaved();
    refreshRuns();
    const m = location.hash.match(/run=([\w-]+)/);
    if (m) openRun(m[1], true);
    else {
      $("#text").value = window.SAMPLES[0].build(localToday());
      updateCount();
    }
  }

  init().catch((err) => {
    console.error(err);
    $("#input-error").textContent = "Couldn't reach the server. Refresh to try again.";
  });
})();
