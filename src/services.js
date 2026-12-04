// Outside services the server calls, each with a hard timeout so a slow service can never hang a run.
const crypto = require("crypto");

async function fetchJson(url, { timeoutMs = 4000, ...init } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`Timed out after ${timeoutMs} ms`)), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText || "HTTP error"} from ${new URL(url).host}`);
    return await res.json();
  } catch (err) {
    if (err.name === "AbortError" || ctrl.signal.aborted) throw new Error(`Timed out after ${timeoutMs} ms calling ${new URL(url).host}`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// ---- Public holidays: Nager.Date (free, no key) ----
const HOLIDAY_API = process.env.HOLIDAY_API || "https://date.nager.at/api/v3";

async function fetchHolidays(country, year) {
  const data = await fetchJson(`${HOLIDAY_API}/PublicHolidays/${year}/${country}`);
  if (!Array.isArray(data)) throw new Error("Holiday service returned an unexpected shape");
  return data
    .filter((h) => h.global !== false)
    .map((h) => ({ date: h.date, name: h.localName && h.localName !== h.name ? `${h.name} (${h.localName})` : h.name }));
}

// ---- AI polish: any OpenAI-compatible endpoint (Replit AI Integrations or OPENAI_API_KEY) ----
function aiConfig() {
  const key = process.env.AI_INTEGRATIONS_OPENAI_API_KEY || process.env.OPENAI_API_KEY;
  if (!key) return null;
  const base = (process.env.AI_INTEGRATIONS_OPENAI_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  return { key, base, model: process.env.AI_MODEL || "gpt-4o-mini" };
}

async function aiPolish(tasks) {
  const cfg = aiConfig();
  if (!cfg) return null;
  const payload = tasks.slice(0, 40).map((t, i) => ({ id: i, title: t.title, category: t.category, due: t.due_date, source: t.source.slice(0, 240) }));
  const body = {
    model: cfg.model,
    temperature: 0.2,
    response_format: { type: "json_object" },
    messages: [
      { role: "system", content: "You tidy task lists. For each task return a short, specific title (max 70 chars, imperative or noun phrase, no dates) and one concrete first step (max 90 chars). Never invent dates or tasks. Reply as JSON: {\"tasks\":[{\"id\":0,\"title\":\"...\",\"first_step\":\"...\"}]}" },
      { role: "user", content: JSON.stringify(payload) },
    ],
  };
  const res = await fetchJson(`${cfg.base}/chat/completions`, {
    method: "POST",
    timeoutMs: 15000,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${cfg.key}` },
    body: JSON.stringify(body),
  });
  const parsed = JSON.parse(res.choices?.[0]?.message?.content || "{}");
  if (!Array.isArray(parsed.tasks)) throw new Error("AI reply was not in the expected format");
  const byId = new Map(parsed.tasks.map((t) => [t.id, t]));
  let changed = 0;
  const polished = tasks.map((t, i) => {
    const p = byId.get(i);
    if (!p || typeof p.title !== "string" || !p.title.trim()) return t;
    changed++;
    return { ...t, title: p.title.trim().slice(0, 110), first_step: typeof p.first_step === "string" ? p.first_step.trim().slice(0, 140) : t.first_step, ai: true };
  });
  return { tasks: polished, changed, model: cfg.model };
}

// ---- Calendar file (RFC 5545) ----
function icsEscape(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}
function fold(line) {
  const out = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 75) {
    let cut = 75;
    while (Buffer.byteLength(rest.slice(0, cut)) > 75) cut--;
    out.push(rest.slice(0, cut));
    rest = " " + rest.slice(cut);
  }
  out.push(rest);
  return out.join("\r\n");
}
const compact = (iso) => iso.replace(/-/g, "");
function nextDay(iso) {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function buildIcs(tasks, runId) {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//DeadlineRadar//Plan//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:DeadlineRadar plan"];
  let events = 0;
  const uid = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 16) + "@deadline-radar";
  for (const t of tasks) {
    if (!t.due_date || (t.days_left !== null && t.days_left < 0)) continue;
    const desc = [`Priority: ${t.priority} (${t.score}/100)`, t.first_step && `First step: ${t.first_step}`, ...t.flags.map((f) => `⚠ ${f.text}`), `From: "${t.source}"`].filter(Boolean).join("\n");
    lines.push("BEGIN:VEVENT", `UID:${uid(t.dedupe_key)}`, `DTSTAMP:${stamp}`);
    if (t.due_time) {
      lines.push(`DTSTART:${compact(t.due_date)}T${t.due_time.replace(":", "")}00`, "DURATION:PT30M");
    } else {
      lines.push(`DTSTART;VALUE=DATE:${compact(t.due_date)}`, `DTEND;VALUE=DATE:${compact(nextDay(t.due_date))}`);
    }
    lines.push(`SUMMARY:${icsEscape((t.priority === "high" ? "🔴 " : "") + t.title)}`, `DESCRIPTION:${icsEscape(desc)}`, `CATEGORIES:${t.category.toUpperCase()}`,
      "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsEscape(t.title)}`, "TRIGGER:-P1D", "END:VALARM", "END:VEVENT");
    events++;
    if (t.start_by && t.start_by !== t.due_date) {
      lines.push("BEGIN:VEVENT", `UID:${uid("start|" + t.dedupe_key)}`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${compact(t.start_by)}`, `DTEND;VALUE=DATE:${compact(nextDay(t.start_by))}`,
        `SUMMARY:${icsEscape("▶ Start: " + t.title)}`, `DESCRIPTION:${icsEscape(`Due ${t.due_date}. ${t.first_step || ""}`)}`, "END:VEVENT");
      events++;
    }
  }
  lines.push("END:VCALENDAR");
  return { ics: lines.map(fold).join("\r\n") + "\r\n", events };
}

module.exports = { fetchHolidays, aiPolish, aiConfig, buildIcs, fetchJson };
