// The run engine. Every step reports real "started / succeeded / retrying / fallback / failed" events
// as it runs; the page draws the diagram from those events, and they are saved so any run can be replayed.
// Each step's output is checkpointed in the database, so a failed run resumes from the step that failed
// without redoing (or losing) the work before it.
const crypto = require("crypto");
const { performance } = require("perf_hooks");
const X = require("./extract");
const S = require("./services");

const STEPS = [
  { id: "receive", label: "Receive & validate", lane: "server", what: "Checks the text and settings the page sent." },
  { id: "checkpoint", label: "Save input", lane: "database", what: "Saves your text first, so nothing is lost if a later step fails." },
  { id: "classify", label: "Classify document", lane: "server", what: "Works out what kind of document this is." },
  { id: "extract", label: "Find dates & tasks", lane: "server", what: "Finds every date (\"next Fri\", \"10/14\", \"Oct 3\") and the task it belongs to." },
  { id: "holidays", label: "Public holidays API", lane: "outside", what: "Asks Nager.Date for public holidays so deadlines on closed days get flagged.", maxAttempts: 3 },
  { id: "enrich", label: "AI polish", lane: "outside", what: "Optionally asks an AI model to tidy titles and suggest a first step.", maxAttempts: 2 },
  { id: "plan", label: "Prioritize & schedule", lane: "server", what: "Scores urgency, works back start dates, spots crunch days." },
  { id: "save", label: "Save tasks", lane: "database", what: "Writes tasks in one transaction. Re-runs update rather than duplicate." },
  { id: "export", label: "Build calendar file", lane: "server", what: "Builds an .ics file with deadlines, start dates and reminders." },
  { id: "respond", label: "Send plan to page", lane: "page", what: "Sends the finished plan back to your browser." },
];
const STEP_IDS = STEPS.map((s) => s.id);
const COUNTRIES = ["US", "GB", "CA", "AU", "NZ", "IE", "DE", "FR", "ES", "IT", "NL", "SE", "BR", "MX", "JP", "SG", "ZA"];
const MAX_CHARS = 20000;
const HOLIDAY_CACHE_DAYS = 7;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class StepError extends Error {}

function validate(body) {
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (!text) throw new StepError("There's no text to read. Paste a syllabus, email, job post or notes.");
  if (text.length > MAX_CHARS) throw new StepError(`That's ${text.length.toLocaleString()} characters; the limit is ${MAX_CHARS.toLocaleString()}.`);
  const country = COUNTRIES.includes(body.country) ? body.country : "US";
  const serverToday = new Date().toISOString().slice(0, 10);
  // The browser sends its own local date so "tomorrow" means the user's tomorrow, not the server's.
  const today = /^\d{4}-\d{2}-\d{2}$/.test(body.today || "") && Math.abs(X.daysBetween(serverToday, body.today)) <= 1 ? body.today : serverToday;
  const chaos = body.chaos || {};
  return {
    text,
    options: {
      country,
      today,
      dayFirst: Boolean(body.dayFirst),
      chaos: { flaky: Boolean(chaos.flaky), outage: Boolean(chaos.outage), crash: Boolean(chaos.crash) },
    },
  };
}

// Step implementations. Each returns { data, summary, status? } and may throw to trigger retry/fallback.
const IMPL = {
  async classify(ctx) {
    const c = X.classify(ctx.text);
    return { data: c, summary: `Looks like ${/^[aeiou]/i.test(c.label) ? "an" : "a"} ${c.label.toLowerCase()} (${Math.round(c.confidence * 100)}% sure)` };
  },

  async extract(ctx) {
    const tasks = X.extractTasks(ctx.text, ctx.options.today, { dayFirst: ctx.options.dayFirst });
    const dated = tasks.filter((t) => t.due_date).length;
    const undated = tasks.length - dated;
    return {
      data: { tasks },
      summary: tasks.length ? `Found ${dated} dated item${dated === 1 ? "" : "s"}${undated ? ` and ${undated} undated action item${undated === 1 ? "" : "s"}` : ""}` : "No dates or action items found",
    };
  },

  async holidays(ctx, attempt) {
    const { country, chaos } = ctx.options;
    const tasks = ctx.out.extract.tasks;
    const years = [...new Set(tasks.filter((t) => t.due_date).map((t) => Number(t.due_date.slice(0, 4))))];
    if (!years.length) years.push(Number(ctx.options.today.slice(0, 4)));
    const holidays = [];
    let live = 0;
    let cached = 0;
    for (const year of years) {
      const { rows } = await ctx.db.query("SELECT data, fetched_at FROM holidays_cache WHERE country = $1 AND year = $2", [country, year]);
      const fresh = rows[0] && Date.now() - new Date(rows[0].fetched_at).getTime() < HOLIDAY_CACHE_DAYS * 86400000;
      // Chaos mode always goes to the network, so the failure handling is exercised for real.
      if (fresh && !chaos.flaky && !chaos.outage) {
        holidays.push(...rows[0].data);
        cached++;
        continue;
      }
      if (chaos.outage) throw new Error("503 Service Unavailable from date.nager.at (chaos: outage)");
      if (chaos.flaky && attempt <= 2) throw new Error("ECONNRESET: socket hang up (chaos: flaky network)");
      const list = await S.fetchHolidays(country, year);
      await ctx.db.query(
        `INSERT INTO holidays_cache (country, year, data, fetched_at) VALUES ($1, $2, $3, now())
         ON CONFLICT (country, year) DO UPDATE SET data = EXCLUDED.data, fetched_at = now()`,
        [country, year, JSON.stringify(list)]
      );
      holidays.push(...list);
      live++;
    }
    return {
      data: { holidays, source: live ? "live" : "cache" },
      summary: `${holidays.length} ${country} holidays for ${years.join(", ")} (${live ? `${live} fetched live` : ""}${live && cached ? ", " : ""}${cached ? `${cached} from cache` : ""})`,
    };
  },

  async enrich(ctx) {
    const tasks = ctx.out.extract.tasks;
    if (!S.aiConfig()) return { status: "skipped", data: { tasks, ai: false }, summary: "No AI key set, so the rule-based titles are kept" };
    if (!tasks.length) return { status: "skipped", data: { tasks, ai: false }, summary: "Nothing to polish" };
    const r = await S.aiPolish(tasks);
    return { data: { tasks: r.tasks, ai: true }, summary: `${r.model} tidied ${r.changed} title${r.changed === 1 ? "" : "s"}` };
  },

  async plan(ctx) {
    const base = ctx.out.enrich?.tasks || ctx.out.extract.tasks;
    const planned = X.plan(base, ctx.options.today, ctx.out.holidays.holidays).map((t) =>
      // Keep an AI-written first step if the AI step produced one.
      t.ai ? { ...t, first_step: base.find((b) => b.title === t.title && b.due_date === t.due_date)?.first_step || t.first_step } : t);
    const high = planned.filter((t) => t.priority === "high").length;
    const crunch = new Set(planned.filter((t) => t.flags.some((f) => f.kind === "crunch")).map((t) => t.due_date)).size;
    const onHoliday = planned.filter((t) => t.flags.some((f) => f.kind === "holiday")).length;
    const bits = [`${high} high priority`];
    if (crunch) bits.push(`${crunch} crunch day${crunch === 1 ? "" : "s"}`);
    if (onHoliday) bits.push(`${onHoliday} on a holiday`);
    return { data: { tasks: planned }, summary: bits.join(" · ") };
  },

  async save(ctx) {
    const tasks = ctx.out.plan.tasks;
    const crash = ctx.options.chaos.crash && ctx.priorAttempts === 0;
    const result = await ctx.db.tx(async (q) => {
      let inserted = 0;
      let updated = 0;
      for (let i = 0; i < tasks.length; i++) {
        // Chaos: the process "dies" halfway through the batch. The transaction rolls back, so the
        // database never holds half a plan, and Resume replays this step from its saved input.
        if (crash && i >= Math.floor(tasks.length / 2)) throw new Error(`Process crashed after writing ${i} of ${tasks.length} tasks (chaos: crash). Transaction rolled back`);
        const t = tasks[i];
        const { rows } = await q.query(
          `INSERT INTO tasks (dedupe_key, title, due_date, due_time, category, priority, score, start_by, owner, first_step, flags, source_run)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
           ON CONFLICT (dedupe_key) DO UPDATE SET title = EXCLUDED.title, due_time = EXCLUDED.due_time, category = EXCLUDED.category,
             priority = EXCLUDED.priority, score = EXCLUDED.score, start_by = EXCLUDED.start_by, owner = EXCLUDED.owner,
             first_step = EXCLUDED.first_step, flags = EXCLUDED.flags, source_run = EXCLUDED.source_run, updated_at = now()
           RETURNING id, (xmax = 0) AS inserted`,
          [t.dedupe_key, t.title, t.due_date, t.due_time, t.category, t.priority, t.score, t.start_by, t.owner, t.first_step, JSON.stringify(t.flags), ctx.runId]
        );
        if (rows[0].inserted) inserted++;
        else updated++;
      }
      if (crash && tasks.length < 2) throw new Error("Process crashed before commit (chaos: crash). Transaction rolled back");
      return { inserted, updated };
    });
    return { data: result, summary: `Saved ${result.inserted} new, updated ${result.updated} existing (no duplicates)` };
  },

  async export(ctx) {
    const { ics, events } = S.buildIcs(ctx.out.plan.tasks, ctx.runId);
    await ctx.db.query("UPDATE runs SET ics = $2 WHERE id = $1", [ctx.runId, ics]);
    return { data: { events }, summary: `Calendar file with ${events} event${events === 1 ? "" : "s"} and reminders` };
  },
};

// Fallbacks: what a step does when every attempt failed, instead of failing the whole run.
const FALLBACK = {
  async holidays(ctx, err) {
    const { country } = ctx.options;
    const { rows } = await ctx.db.query("SELECT data, fetched_at, year FROM holidays_cache WHERE country = $1", [country]);
    if (rows.length) {
      const holidays = rows.flatMap((r) => r.data);
      const oldest = rows.map((r) => new Date(r.fetched_at)).sort((a, b) => a - b)[0];
      return { data: { holidays, source: "stale-cache" }, summary: `Service down, so used ${holidays.length} cached holidays (saved ${oldest.toISOString().slice(0, 10)})` };
    }
    return { data: { holidays: [], source: "none" }, summary: "Service down and nothing cached, so the plan is made without holiday checks" };
  },
  async enrich(ctx) {
    return { data: { tasks: ctx.out.extract.tasks, ai: false }, summary: "AI unavailable, so the rule-based titles and first steps are kept" };
  },
};

function makeRunId() {
  return "run_" + Date.now().toString(36) + crypto.randomBytes(3).toString("hex");
}

// Runs (or resumes) a pipeline. `send(obj)` streams each event to the page as it happens.
async function execute({ db, send, body, resumeId }) {
  let runId;
  let text;
  let options;
  let seq = 0;
  let persisted = false;
  const buffer = [];
  const out = {};
  const stepState = {};
  let writeChain = Promise.resolve();

  const persist = (evt) => {
    writeChain = writeChain.then(() =>
      db.query("INSERT INTO run_events (run_id, seq, at, step, status, detail) VALUES ($1,$2,$3,$4,$5,$6)", [evt.run_id, evt.seq, evt.at, evt.step, evt.status, JSON.stringify(evt.detail || {})])
    ).catch((e) => console.error("event write failed", e.message));
  };
  const emit = (step, status, detail = {}) => {
    const evt = { type: "event", run_id: runId, seq: seq++, at: new Date().toISOString(), step, status, detail };
    send(evt);
    if (persisted) persist(evt);
    else buffer.push(evt);
  };
  const saveStep = (step, status, attempts, data, durationMs) =>
    db.query(
      `INSERT INTO run_steps (run_id, step, status, attempts, output, duration_ms, updated_at) VALUES ($1,$2,$3,$4,$5,$6, now())
       ON CONFLICT (run_id, step) DO UPDATE SET status = EXCLUDED.status, attempts = EXCLUDED.attempts, output = EXCLUDED.output, duration_ms = EXCLUDED.duration_ms, updated_at = now()`,
      [runId, step, status, attempts, data === undefined ? null : JSON.stringify(data), durationMs === undefined ? null : Math.round(durationMs)]
    );

  let startIndex;
  if (resumeId) {
    const { rows } = await db.query("SELECT * FROM runs WHERE id = $1", [resumeId]);
    const run = rows[0];
    if (!run) throw new StepError("That run doesn't exist.");
    if (run.status !== "failed") throw new StepError(`Only a failed run can be resumed; this one is ${run.status}.`);
    runId = run.id;
    text = run.input;
    options = { ...run.options, chaos: { ...run.options.chaos, flaky: false, outage: false } }; // outages are over on resume; a crash replays honestly
    persisted = true;
    const maxSeq = await db.query("SELECT COALESCE(MAX(seq), -1) AS m FROM run_events WHERE run_id = $1", [runId]);
    seq = Number(maxSeq.rows[0].m) + 1;
    const steps = await db.query("SELECT step, status, attempts, output, duration_ms FROM run_steps WHERE run_id = $1", [runId]);
    for (const r of steps.rows) stepState[r.step] = r;
    await db.query("UPDATE runs SET status = 'running', failed_step = NULL, error = NULL WHERE id = $1", [runId]);
    emit("run", "resumed", { from: run.failed_step });
    startIndex = 0;
  } else {
    runId = makeRunId();
    emit("run", "started", {});
    // Step 1: receive (before the run exists in the database, so its events are buffered).
    emit("receive", "started", { attempt: 1 });
    const t = performance.now();
    try {
      ({ text, options } = validate(body));
    } catch (err) {
      emit("receive", "failed", { error: err.message, durationMs: performance.now() - t, attempt: 1 });
      emit("run", "failed", { failedStep: "receive", error: err.message });
      return { runId: null, status: "failed", error: err.message };
    }
    const recvMs = performance.now() - t;
    const chaosOn = Object.entries(options.chaos).filter(([, v]) => v).map(([k]) => k);
    emit("receive", "succeeded", { durationMs: recvMs, attempt: 1, summary: `${text.length.toLocaleString()} characters, ${text.split("\n").length} lines · ${options.country}${chaosOn.length ? ` · chaos: ${chaosOn.join(", ")}` : ""}` });

    // Step 2: checkpoint. Saving the input first is what makes every later failure recoverable.
    emit("checkpoint", "started", { attempt: 1 });
    const t2 = performance.now();
    const hash = crypto.createHash("sha256").update(text).digest("hex").slice(0, 16);
    await db.query("INSERT INTO runs (id, status, input, input_hash, options) VALUES ($1, 'running', $2, $3, $4)", [runId, text, hash, JSON.stringify(options)]);
    persisted = true;
    for (const evt of buffer) persist(evt);
    await saveStep("receive", "succeeded", 1, { chars: text.length }, recvMs);
    const cpMs = performance.now() - t2;
    await saveStep("checkpoint", "succeeded", 1, { hash }, cpMs);
    emit("checkpoint", "succeeded", { durationMs: cpMs, attempt: 1, summary: `Saved as ${runId}` });
    stepState.receive = { status: "succeeded" };
    stepState.checkpoint = { status: "succeeded" };
    startIndex = 2;
  }

  const ctx = { db, runId, text, options, out, priorAttempts: 0 };

  for (let i = startIndex; i < STEPS.length; i++) {
    const step = STEPS[i];
    if (step.id === "respond") break;
    const prev = stepState[step.id];
    if (resumeId && prev && prev.status !== "failed") {
      // Restored from checkpoint: no work redone, the saved output is reused.
      out[step.id] = prev.output;
      emit(step.id, "restored", { summary: "Reused the saved result from the checkpoint", savedDurationMs: prev.duration_ms });
      continue;
    }
    if (!IMPL[step.id]) continue;
    ctx.priorAttempts = prev ? prev.attempts : 0;
    const max = step.maxAttempts || 1;
    let done = false;
    for (let attempt = 1; attempt <= max && !done; attempt++) {
      emit(step.id, "started", { attempt });
      const t = performance.now();
      try {
        const r = await IMPL[step.id](ctx, attempt);
        const ms = performance.now() - t;
        out[step.id] = r.data;
        const status = r.status || "succeeded";
        await saveStep(step.id, status, ctx.priorAttempts + attempt, r.data, ms);
        emit(step.id, status, { durationMs: ms, attempt, summary: r.summary });
        done = true;
      } catch (err) {
        const ms = performance.now() - t;
        if (attempt < max) {
          const backoffMs = 200 * 2 ** (attempt - 1);
          emit(step.id, "retrying", { error: err.message, durationMs: ms, attempt, backoffMs });
          await sleep(backoffMs); // real exponential backoff between attempts, not a display delay
          continue;
        }
        if (FALLBACK[step.id]) {
          const tf = performance.now();
          const r = await FALLBACK[step.id](ctx, err);
          const fms = performance.now() - tf;
          out[step.id] = r.data;
          await saveStep(step.id, "fallback", ctx.priorAttempts + attempt, r.data, ms + fms);
          emit(step.id, "fallback", { error: err.message, durationMs: ms + fms, attempt, summary: r.summary });
          done = true;
        } else {
          await saveStep(step.id, "failed", ctx.priorAttempts + attempt, null, ms);
          await db.query("UPDATE runs SET status = 'failed', failed_step = $2, error = $3 WHERE id = $1", [runId, step.id, err.message]);
          emit(step.id, "failed", { error: err.message, durationMs: ms, attempt });
          emit("run", "failed", { failedStep: step.id, error: err.message, resumable: true });
          await writeChain;
          return { runId, status: "failed", failedStep: step.id, error: err.message };
        }
      }
    }
  }

  // Final step: the plan goes back to the page.
  emit("respond", "started", { attempt: 1 });
  const t = performance.now();
  const tasks = out.plan.tasks;
  const summary = {
    docType: out.classify,
    taskCount: tasks.length,
    high: tasks.filter((x) => x.priority === "high").length,
    holidaysSource: out.holidays.source,
    ai: Boolean(out.enrich && out.enrich.ai),
    events: out.export.events,
  };
  await db.query("UPDATE runs SET status = 'succeeded', finished_at = now(), doc_type = $2, summary = $3 WHERE id = $1", [runId, out.classify.type, JSON.stringify(summary)]);
  send({ type: "result", run_id: runId, tasks, summary, options });
  const ms = performance.now() - t;
  await saveStep("respond", "succeeded", 1, null, ms);
  emit("respond", "succeeded", { durationMs: ms, attempt: 1, summary: `${tasks.length} task${tasks.length === 1 ? "" : "s"} delivered` });
  emit("run", "succeeded", {});
  await writeChain;
  return { runId, status: "succeeded" };
}

module.exports = { execute, STEPS, STEP_IDS, COUNTRIES, StepError, validate };
