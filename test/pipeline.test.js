// End-to-end runs against a real (embedded) Postgres, including every chaos mode and resume.
const test = require("node:test");
const assert = require("node:assert/strict");
const { connect } = require("../src/db");
const services = require("../src/services");
const { execute } = require("../src/pipeline");
const SAMPLES = require("../public/samples");

const TODAY = new Date().toISOString().slice(0, 10);
const HOLIDAYS = [{ date: "2026-12-25", name: "Christmas Day" }, { date: "2027-01-01", name: "New Year's Day" }];
let calls = 0;
services.fetchHolidays = async () => { calls++; return HOLIDAYS; }; // no network in tests

async function run(db, body, resumeId) {
  const sent = [];
  const r = await execute({ db, send: (m) => sent.push(m), body, resumeId });
  return { ...r, sent, events: sent.filter((m) => m.type === "event") };
}
const statusOf = (events, step) => events.filter((e) => e.step === step).map((e) => e.status);
const body = (chaos = {}, i = 0) => ({ text: SAMPLES[i].build(TODAY), country: "US", today: TODAY, chaos });

let db;
test.before(async () => { db = await connect({ url: "", dataDir: ":memory:" }); });
test.after(async () => { await db.close(); });

test("a clean run succeeds, saves tasks and records every event", async () => {
  const r = await run(db, body());
  assert.equal(r.status, "succeeded");
  const steps = ["receive", "checkpoint", "classify", "extract", "holidays", "enrich", "plan", "save", "export", "respond"];
  for (const s of steps) assert.ok(statusOf(r.events, s).length >= 2, `events for ${s}`);
  assert.deepEqual(statusOf(r.events, "enrich"), ["started", "skipped"]);
  const result = r.sent.find((m) => m.type === "result");
  assert.ok(result.tasks.length >= 5);
  const saved = await db.query("SELECT count(*)::int AS n FROM run_events WHERE run_id = $1", [r.runId]);
  assert.equal(saved.rows[0].n, r.events.length);
  const ics = await db.query("SELECT ics FROM runs WHERE id = $1", [r.runId]);
  assert.match(ics.rows[0].ics, /BEGIN:VCALENDAR[\s\S]+BEGIN:VEVENT[\s\S]+END:VCALENDAR/);
});

test("running the same text again updates instead of duplicating", async () => {
  const before = (await db.query("SELECT count(*)::int AS n FROM tasks")).rows[0].n;
  const r = await run(db, body());
  const after = (await db.query("SELECT count(*)::int AS n FROM tasks")).rows[0].n;
  assert.equal(after, before);
  assert.match(r.events.find((e) => e.step === "save" && e.status === "succeeded").detail.summary, /Saved 0 new/);
});

test("flaky network: two failures, backoff, then success", async () => {
  calls = 0;
  const r = await run(db, body({ flaky: true }, 1));
  assert.equal(r.status, "succeeded");
  assert.deepEqual(statusOf(r.events, "holidays"), ["started", "retrying", "started", "retrying", "started", "succeeded"]);
  const retries = r.events.filter((e) => e.status === "retrying");
  assert.deepEqual(retries.map((e) => e.detail.backoffMs), [200, 400]);
  assert.ok(new Date(r.events.find((e) => e.step === "holidays" && e.status === "succeeded").at) - new Date(retries[0].at) >= 590);
});

test("outage: retries run out, the fallback uses cached holidays and the run still succeeds", async () => {
  const r = await run(db, body({ outage: true }, 2));
  assert.equal(r.status, "succeeded");
  const fb = r.events.find((e) => e.step === "holidays" && e.status === "fallback");
  assert.ok(fb, "fallback event");
  assert.match(fb.detail.summary, /cached holidays/);
  assert.equal(r.sent.find((m) => m.type === "result").summary.holidaysSource, "stale-cache");
});

test("crash mid-save rolls back, then resume restores finished steps and completes", async () => {
  const text = SAMPLES[3].build(TODAY) + "\nUnique crash-test item due tomorrow";
  const before = (await db.query("SELECT count(*)::int AS n FROM tasks")).rows[0].n;
  const r1 = await run(db, { text, country: "US", today: TODAY, chaos: { crash: true } });
  assert.equal(r1.status, "failed");
  assert.equal(r1.failedStep, "save");
  assert.equal((await db.query("SELECT count(*)::int AS n FROM tasks")).rows[0].n, before, "nothing half-written");
  const run1 = (await db.query("SELECT status, failed_step FROM runs WHERE id = $1", [r1.runId])).rows[0];
  assert.deepEqual(run1, { status: "failed", failed_step: "save" });

  const r2 = await run(db, {}, r1.runId);
  assert.equal(r2.status, "succeeded");
  for (const s of ["receive", "checkpoint", "classify", "extract", "holidays", "enrich", "plan"]) {
    assert.deepEqual(statusOf(r2.events, s), ["restored"], `${s} restored, not redone`);
  }
  assert.deepEqual(statusOf(r2.events, "save"), ["started", "succeeded"]);
  const after = (await db.query("SELECT count(*)::int AS n FROM tasks")).rows[0].n;
  assert.ok(after > before);
  const seqs = (await db.query("SELECT seq FROM run_events WHERE run_id = $1 ORDER BY seq", [r1.runId])).rows.map((x) => x.seq);
  assert.deepEqual(seqs, seqs.map((_, i) => i), "one continuous event history across both attempts");
});

test("a finished run cannot be resumed; empty text fails cleanly at receive", async () => {
  const ok = await run(db, body());
  await assert.rejects(() => execute({ db, send: () => {}, resumeId: ok.runId }), /Only a failed run/);
  const bad = await run(db, { text: "   " });
  assert.equal(bad.status, "failed");
  assert.deepEqual(statusOf(bad.events, "receive"), ["started", "failed"]);
});
