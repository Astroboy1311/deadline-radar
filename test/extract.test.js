const test = require("node:test");
const assert = require("node:assert/strict");
const X = require("../src/extract");
const SAMPLES = require("../public/samples");

const TODAY = "2026-12-04"; // a Friday
const one = (text, opts) => X.findDates(text, TODAY, opts).map((d) => d.date);

test("absolute dates in many formats", () => {
  assert.deepEqual(one("due 2026-12-20"), ["2026-12-20"]);
  assert.deepEqual(one("due Dec 20"), ["2026-12-20"]);
  assert.deepEqual(one("due December 20th, 2027"), ["2027-12-20"]);
  assert.deepEqual(one("due 20 Dec"), ["2026-12-20"]);
  assert.deepEqual(one("due the 3rd of January"), ["2027-01-03"]);
  assert.deepEqual(one("due 12/20"), ["2026-12-20"]);
  assert.deepEqual(one("due 3/4", { dayFirst: true }), ["2027-04-03"]);
  assert.deepEqual(one("due 20.12.2026"), ["2026-12-20"]);
  assert.deepEqual(one("due Fri, Dec 11"), ["2026-12-11"]);
});

test("a month-day with no year rolls to next year unless it was recent", () => {
  assert.deepEqual(one("Feb 3"), ["2027-02-03"]);
  assert.deepEqual(one("Nov 20"), ["2026-11-20"]); // 14 days ago: this year's, flagged as passed later
  assert.deepEqual(one("Jan 15"), ["2027-01-15"]);
});

test("relative dates", () => {
  assert.deepEqual(one("today"), ["2026-12-04"]);
  assert.deepEqual(one("tomorrow"), ["2026-12-05"]);
  assert.deepEqual(one("day after tomorrow"), ["2026-12-06"]);
  assert.deepEqual(one("in 3 days"), ["2026-12-07"]);
  assert.deepEqual(one("in two weeks"), ["2026-12-18"]);
  assert.deepEqual(one("by Wednesday"), ["2026-12-09"]);
  assert.deepEqual(one("by Friday"), ["2026-12-11"]); // said on a Friday = next Friday
  assert.deepEqual(one("next Monday"), ["2026-12-07"]);
  assert.deepEqual(one("next Friday"), ["2026-12-11"]);
  assert.deepEqual(one("end of week"), ["2026-12-04"]);
  assert.deepEqual(one("end of the month"), ["2026-12-31"]);
  assert.deepEqual(one("Thu"), ["2026-12-10"]);
});

test("ordinary words are not dates", () => {
  assert.deepEqual(one("we sat in the sun and may march on"), []);
  assert.deepEqual(one("version 1.5 and 3.14"), []);
  assert.deepEqual(one("13/45"), []);
});

test("ranges become one item with an end date", () => {
  const [d] = X.findDates("Interviews run Jan 3 through Jan 7", TODAY);
  assert.equal(d.date, "2027-01-03");
  assert.equal(d.end_date, "2027-01-07");
});

test("times", () => {
  assert.equal(X.findTime("due at 11:59 PM").time, "23:59");
  assert.equal(X.findTime("call at 4pm").time, "16:00");
  assert.equal(X.findTime("sync 10:30").time, "10:30");
  assert.equal(X.findTime("lunch at noon").time, "12:00");
  assert.equal(X.findTime("no time here"), null);
});

test("classifies every sample correctly", () => {
  const want = { syllabus: "syllabus", email: "email", job: "job_posting", meeting: "meeting_notes" };
  for (const s of SAMPLES) assert.equal(X.classify(s.build(TODAY)).type, want[s.id], s.id);
});

test("syllabus: clean titles, exam ranked by its no-extensions rule, office hours ignored", () => {
  const tasks = X.plan(X.extractTasks(SAMPLES[0].build(TODAY), TODAY), TODAY);
  const titles = tasks.map((t) => t.title);
  assert.ok(titles.includes("Problem Set 1"));
  assert.ok(titles.includes("Midterm exam, closed book"));
  assert.ok(!titles.some((t) => /office hours|Week \d/i.test(t)), titles.join(" | "));
  const ps1 = tasks.find((t) => t.title === "Problem Set 1");
  assert.equal(ps1.due_time, "23:59");
  assert.equal(ps1.due_date, "2026-12-07");
  const mid = tasks.find((t) => t.title.startsWith("Midterm"));
  assert.equal(mid.category, "exam");
  assert.ok(mid.score > tasks.find((t) => t.title === "Problem Set 2").score);
});

test("email: owners, clause cutting, undated action items", () => {
  const tasks = X.extractTasks(SAMPLES[1].build(TODAY), TODAY);
  const by = (re) => tasks.find((t) => re.test(t.title));
  assert.equal(by(/^Book the meeting room/).owner, "Sam");
  assert.equal(by(/^Book the meeting room/).due_time, "16:00");
  assert.equal(by(/^Registration for the hackathon$/).due_date, "2026-12-09");
  assert.equal(by(/^Project pitch deck$/).due_date, "2026-12-11");
  assert.equal(by(/^Update the README/).owner, "Jordan");
  assert.equal(by(/dietary restrictions/).due_date, null);
});

test("planning: start-by dates skip weekends and holidays, flags are raised", () => {
  const tasks = [
    { title: "Essay", due_date: "2026-12-28", category: "assignment", source: "Essay due Dec 28" },
    { title: "Pay rent", due_date: "2026-12-25", category: "payment", source: "Pay rent Dec 25" },
    { title: "Quiz", due_date: "2026-12-07", category: "exam", source: "Quiz Dec 7" },
    { title: "Lab", due_date: "2026-12-07", category: "assignment", source: "Lab Dec 7" },
  ];
  const planned = X.plan(tasks, TODAY, [{ date: "2026-12-25", name: "Christmas Day" }]);
  const get = (t) => planned.find((p) => p.title === t);
  assert.equal(get("Essay").start_by, "2026-12-24"); // Dec 25 is a holiday, so it works back a day
  assert.ok(get("Pay rent").flags.some((f) => f.kind === "holiday"));
  assert.ok(get("Quiz").flags.some((f) => f.kind === "crunch"));
  assert.ok(get("Quiz").flags.some((f) => f.kind === "tight"));
  assert.equal(get("Quiz").start_by, TODAY);
});

test("same title and date in one document is one task", () => {
  const tasks = X.extractTasks("Essay due Dec 20.\nReminder: essay due Dec 20!", TODAY);
  assert.equal(tasks.length, 1);
});
