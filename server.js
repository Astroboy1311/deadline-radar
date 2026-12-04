// DeadlineRadar server: serves the page, runs pipelines and streams their events, and stores everything.
const path = require("path");
const express = require("express");
const { connect } = require("./src/db");
const { execute, STEPS, COUNTRIES, StepError } = require("./src/pipeline");
const { aiConfig } = require("./src/services");

const PORT = Number(process.env.PORT) || 5000;

function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref();
  return (req, res, next) => {
    const key = req.ip;
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    if (n > max) return res.status(429).json({ error: "Too many runs in a minute. Take a breath and try again shortly." });
    next();
  };
}

async function createApp(db) {
  const app = express();
  app.set("trust proxy", true);
  app.disable("x-powered-by");
  app.use(express.json({ limit: "200kb" }));
  app.use((req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin" });
    next();
  });
  app.use(express.static(path.join(__dirname, "public"), { extensions: ["html"], maxAge: 0 }));

  const active = new Set();

  // Streams one JSON object per line while the pipeline runs, so the diagram updates live.
  async function stream(req, res, args) {
    res.set({ "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    const send = (obj) => { if (!res.writableEnded) res.write(JSON.stringify(obj) + "\n"); };
    try {
      const r = await execute({ db, send, ...args });
      send({ type: "done", ...r });
    } catch (err) {
      console.error(err);
      send({ type: "error", error: err instanceof StepError ? err.message : "Something went wrong on the server. The run was saved and can be resumed." });
    } finally {
      res.end();
    }
  }

  const limit = rateLimiter({ windowMs: 60000, max: 20 });

  app.get("/api/meta", (req, res) => {
    res.json({ steps: STEPS, countries: COUNTRIES, ai: Boolean(aiConfig()), database: db.kind });
  });

  app.post("/api/runs", limit, (req, res) => stream(req, res, { body: req.body || {} }));

  app.post("/api/runs/:id/resume", limit, async (req, res) => {
    const id = req.params.id;
    if (active.has(id)) return res.status(409).json({ error: "This run is already resuming." });
    active.add(id);
    try {
      await stream(req, res, { resumeId: id });
    } finally {
      active.delete(id);
    }
  });

  app.get("/api/runs", async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, created_at, finished_at, status, doc_type, failed_step, error, summary, options->'chaos' AS chaos, left(input, 120) AS preview
       FROM runs ORDER BY created_at DESC LIMIT 25`);
    res.json(rows);
  });

  app.get("/api/runs/:id", async (req, res) => {
    const run = (await db.query("SELECT id, created_at, finished_at, status, doc_type, failed_step, error, summary, options, input FROM runs WHERE id = $1", [req.params.id])).rows[0];
    if (!run) return res.status(404).json({ error: "Run not found" });
    const events = (await db.query("SELECT seq, at, step, status, detail FROM run_events WHERE run_id = $1 ORDER BY seq", [run.id])).rows;
    const plan = (await db.query("SELECT output FROM run_steps WHERE run_id = $1 AND step = 'plan'", [run.id])).rows[0];
    res.json({ ...run, events, tasks: plan && plan.output ? plan.output.tasks : [] });
  });

  app.get("/api/runs/:id/calendar.ics", async (req, res) => {
    const row = (await db.query("SELECT ics FROM runs WHERE id = $1", [req.params.id])).rows[0];
    if (!row || !row.ics) return res.status(404).send("No calendar for this run yet.");
    res.set({ "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": `attachment; filename="deadline-radar-${req.params.id}.ics"` });
    res.send(row.ics);
  });

  app.get("/api/tasks", async (req, res) => {
    const { rows } = await db.query(
      `SELECT id, title, due_date, due_time, category, priority, score, start_by, owner, first_step, flags, done, source_run, updated_at
       FROM tasks ORDER BY done, (due_date IS NULL), due_date, score DESC LIMIT 300`);
    res.json(rows);
  });

  app.patch("/api/tasks/:id", async (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || typeof req.body?.done !== "boolean") return res.status(400).json({ error: "Send { done: true|false }" });
    const { rows } = await db.query("UPDATE tasks SET done = $2, updated_at = now() WHERE id = $1 RETURNING id, done", [id, req.body.done]);
    if (!rows.length) return res.status(404).json({ error: "Task not found" });
    res.json(rows[0]);
  });

  app.delete("/api/tasks", async (req, res) => {
    if (req.query.done !== "true") return res.status(400).json({ error: "Only clearing finished tasks is supported (?done=true)." });
    const { rows } = await db.query("DELETE FROM tasks WHERE done = true RETURNING id");
    res.json({ deleted: rows.length });
  });

  app.get("/healthz", async (req, res) => {
    try {
      await db.query("SELECT 1");
      res.json({ ok: true, database: db.kind });
    } catch (e) {
      res.status(503).json({ ok: false });
    }
  });

  app.use("/api", (req, res) => res.status(404).json({ error: "Not found" }));
  app.use((err, req, res, next) => {
    console.error(err);
    res.status(err.status || 500).json({ error: err.status === 400 ? "That request wasn't valid JSON." : "Server error" });
  });
  return app;
}

if (require.main === module) {
  (async () => {
    const db = await connect();
    const app = await createApp(db);
    app.listen(PORT, "0.0.0.0", () => console.log(`DeadlineRadar running at http://localhost:${PORT} (database: ${db.kind}, AI: ${aiConfig() ? "on" : "off"})`));
  })().catch((err) => {
    console.error("Failed to start:", err);
    process.exit(1);
  });
}

module.exports = { createApp };
