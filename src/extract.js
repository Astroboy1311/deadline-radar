// Pure text intelligence: classify a document, find every date in it, turn dated (and undated
// action) sentences into tasks, then score and plan them. No I/O here, so it is fully unit-tested.

const DAY = 86400000;
const toMs = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return Date.UTC(y, m - 1, d);
};
const fmt = (ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (iso, n) => fmt(toMs(iso) + n * DAY);
const weekday = (iso) => new Date(toMs(iso)).getUTCDay(); // 0 = Sunday
const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
const validYMD = (y, m, d) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10,
  nov: 11, november: 11, dec: 12, december: 12,
};
const MONTH_RE = "(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept|sep|oct|nov|dec)";
const DAYS = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
const DAY_ABBR = { Sun: 0, Mon: 1, Tue: 2, Tues: 2, Wed: 3, Thu: 4, Thur: 4, Thurs: 4, Fri: 5, Sat: 6 };
const NUM_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

// A month-day with no year means the next time that date comes round, unless it is only a little
// in the past (up to 60 days), in which case it is this year's date and is flagged as passed.
function inferYear(m, d, today) {
  const y = Number(today.slice(0, 4));
  if (!validYMD(y, m, d)) return validYMD(y + 1, m, d) ? ymd(y + 1, m, d) : null;
  const candidate = ymd(y, m, d);
  return daysBetween(candidate, today) > 60 ? (validYMD(y + 1, m, d) ? ymd(y + 1, m, d) : null) : candidate;
}

function nextWeekday(today, target, mode) {
  const cur = weekday(today);
  let delta = (target - cur + 7) % 7;
  if (delta === 0) delta = 7; // "Friday" said on a Friday means next Friday
  if (mode === "next") {
    // "next Friday" = Friday of next calendar week (weeks start Monday)
    const toNextMonday = ((8 - cur) % 7) || 7;
    const nextMonday = addDays(today, toNextMonday);
    return addDays(nextMonday, (target - 1 + 7) % 7);
  }
  return addDays(today, delta);
}

// Finds every date mention in a piece of text. Returns [{date, start, end, text}] in text order.
function findDates(text, today, { dayFirst = false } = {}) {
  const found = [];
  const add = (start, end, date) => {
    if (!date) return;
    if (found.some((f) => start < f.end && end > f.start)) return; // keep the first, most specific match
    found.push({ date, start, end, text: text.slice(start, end) });
  };
  const scan = (re, fn) => {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) add(m.index, m.index + m[0].length, fn(m));
  };

  scan(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/g, (m) => (validYMD(+m[1], +m[2], +m[3]) ? ymd(+m[1], +m[2], +m[3]) : null));
  scan(new RegExp(`\\b(?:(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)[a-z]*\\.?,?\\s+)?${MONTH_RE}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(20\\d{2}))?`, "gi"), (m) => {
    const mo = MONTHS[m[1].toLowerCase()];
    const d = +m[2];
    if (m[3]) return validYMD(+m[3], mo, d) ? ymd(+m[3], mo, d) : null;
    return inferYear(mo, d, today);
  });
  scan(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE}\\.?\\b(?:,?\\s+(20\\d{2}))?`, "gi"), (m) => {
    const mo = MONTHS[m[2].toLowerCase()];
    const d = +m[1];
    if (m[3]) return validYMD(+m[3], mo, d) ? ymd(+m[3], mo, d) : null;
    return inferYear(mo, d, today);
  });
  scan(/(?<![\d/.])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?(?![\d/])/g, (m) => {
    let [a, b] = [+m[1], +m[2]];
    const [mo, d] = dayFirst ? [b, a] : [a, b];
    if (mo < 1 || mo > 12) return null;
    if (m[3]) {
      const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
      return validYMD(y, mo, d) ? ymd(y, mo, d) : null;
    }
    return inferYear(mo, d, today);
  });
  scan(/\b(\d{1,2})\.(\d{1,2})\.(20\d{2})\b/g, (m) => {
    const [d, mo] = [+m[1], +m[2]]; // dotted dates are day-first everywhere they are used
    return validYMD(+m[3], mo, d) ? ymd(+m[3], mo, d) : null;
  });
  scan(/\bday after tomorrow\b/gi, () => addDays(today, 2));
  scan(/\b(?:today|tonight|end of (?:the )?day|eod)\b/gi, () => today);
  scan(/\b(?:tomorrow|tmrw|tmr)\b/gi, () => addDays(today, 1));
  scan(/\bin\s+(\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+(day|week)s?\b/gi, (m) => {
    const n = NUM_WORDS[m[1].toLowerCase()] ?? +m[1];
    return addDays(today, m[2].toLowerCase() === "week" ? n * 7 : n);
  });
  scan(/\b(?:end of (?:the |this )?week|eow)\b/gi, () => nextWeekday(addDays(today, -1), 5));
  scan(/\b(?:end of (?:the |this )?month|eom)\b/gi, () => {
    const [y, mo] = today.split("-").map(Number);
    return fmt(Date.UTC(y, mo, 0));
  });
  scan(/\bnext week\b/gi, () => nextWeekday(today, 1, "next"));
  scan(/\b(?:(this|next|coming)\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi, (m) =>
    nextWeekday(today, DAYS[m[2].toLowerCase()], m[1] && m[1].toLowerCase() === "next" ? "next" : "this"));
  // Abbreviated weekdays only when capitalised, so ordinary words like "sat" or "sun" are not dates.
  scan(/\b(?:(?:[Tt]his|[Nn]ext)\s+)?(Mon|Tues|Tue|Wed|Thurs|Thur|Thu|Fri|Sat|Sun)\b\.?(?![a-z])/g, (m) =>
    nextWeekday(today, DAY_ABBR[m[1]], /^next/i.test(m[0]) ? "next" : "this"));

  found.sort((a, b) => a.start - b.start);
  // Weekday-only mentions are "weak": in "Office hours: Tue 2–4 PM" they describe a routine, not a date.
  for (const f of found) f.weak = /^(?:(?:this|next|coming)\s+)?(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*\.?$/i.test(f.text.trim());
  // Ranges ("Jan 3 through Jan 7", "Mar 2 – Mar 6") become one item with an end date.
  for (let i = 0; i + 1 < found.length; i++) {
    const gap = text.slice(found[i].end, found[i + 1].start);
    if (/^\s*(?:-|–|—|to|through|thru|until|till)\s*$/i.test(gap) && found[i + 1].date >= found[i].date) {
      found[i] = { ...found[i], end: found[i + 1].end, end_date: found[i + 1].date, text: text.slice(found[i].start, found[i + 1].end), weak: false };
      found.splice(i + 1, 1);
    }
  }
  return found;
}

function findTime(text) {
  let m = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/i);
  if (m) {
    let h = +m[1] % 12;
    if (/^p/i.test(m[3])) h += 12;
    const min = m[2] ? +m[2] : 0;
    if (h < 24 && min < 60) return { time: `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`, text: m[0] };
  }
  m = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (m) return { time: `${m[1].padStart(2, "0")}:${m[2]}`, text: m[0] };
  if (/\bnoon\b/i.test(text)) return { time: "12:00", text: "noon" };
  if (/\bmidnight\b/i.test(text)) return { time: "23:59", text: "midnight" };
  return null;
}

// ---------- Document classification ----------

const DOC_SIGNALS = {
  syllabus: [/\bsyllabus\b/i, /\bweek\s*\d+/i, /\blecture/i, /\bmidterm/i, /\bfinal exam/i, /\boffice hours/i, /\bcourse\b/i, /\bgrading\b/i, /\bquiz/i, /\bprofessor|\bTA\b/, /\bproblem set|\bpset\b|\bhomework\b|\bhw\s*\d/i],
  email: [/^from\s*:/im, /^subject\s*:/im, /^(hi|hello|hey|dear)\b/im, /\b(best|kind)? ?regards\b/i, /\bthanks[,!]?\s*$/im, /\bcheers\b/i, /\bplease (let me know|find|reply)\b/i],
  job_posting: [/\bresponsibilities\b/i, /\bqualifications\b/i, /\bapply\b/i, /\bsalary|\bcompensation\b/i, /\b(role|position)\b/i, /\brequirements?\b/i, /\bbenefits\b/i, /\bwe('| a)re looking\b/i, /\byears of experience\b/i, /\binternship\b/i],
  meeting_notes: [/\battendees\b/i, /\baction items?\b/i, /\bagenda\b/i, /\bdecisions?\b/i, /\bfollow[- ]up\b/i, /(^|\s)@\w+/m, /\b[A-Z][a-z]+ (will|to) [a-z]+/, /\bnotes\b/i],
  bills: [/\binvoice\b/i, /\bamount due\b/i, /\bpayment\b/i, /\bbalance\b/i, /\$\s?\d/, /\bautopay\b/i, /\bstatement\b/i],
};
const DOC_LABELS = { syllabus: "Course syllabus", email: "Email", job_posting: "Job posting", meeting_notes: "Meeting notes", bills: "Bills & payments", general: "General notes" };

function classify(text) {
  const scores = {};
  for (const [type, signals] of Object.entries(DOC_SIGNALS)) scores[type] = signals.filter((re) => re.test(text)).length;
  const ranked = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [type, top] = ranked[0];
  const second = ranked[1][1];
  if (top < 2) return { type: "general", label: DOC_LABELS.general, confidence: 0.3, scores };
  const confidence = Math.min(0.99, 0.5 + (top - second) * 0.12 + top * 0.04);
  return { type, label: DOC_LABELS[type], confidence: Math.round(confidence * 100) / 100, scores };
}

// ---------- Segmentation & task extraction ----------

const HEADER_RE = /^\s*(from|to|cc|bcc|sent|date|reply-to)\s*:/i;
const NOISE_RE = /^\s*(hi|hello|hey|dear|thanks|thank you|best|regards|cheers|sincerely)\b[^a-z]*$/i;
const BULLET_RE = /^\s*(?:(?:[-*•‣▪◦–—>]+|\d{1,2}[.)]|\(?[a-z]\))\s+)?(?:\[[ xX]?\]\s*)?/;
const ABBR_END = /\b(?:jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|mr|mrs|ms|dr|prof|st|vs|approx|no|e\.g|i\.e)\.$/i;

function segments(text) {
  const out = [];
  const lines = text.replace(/\r/g, "").split("\n");
  let lineNo = 0;
  for (const raw of lines) {
    lineNo++;
    if (!raw.trim() || HEADER_RE.test(raw) || NOISE_RE.test(raw)) continue;
    const isBullet = raw.match(BULLET_RE)[0].trim().length > 0 && raw.trim().length > 2;
    const checkbox = /\[\s?\]/.test(raw);
    const line = raw.replace(BULLET_RE, "").replace(/\s*[|\t]\s*/g, " · ").replace(/^subject\s*:\s*/i, "").trim();
    const pieces = [];
    for (const part of line.split(/;\s+/)) {
      for (const s of part.split(/(?<=[.!?])\s+(?=[A-Z])/)) {
        if (pieces.length && ABBR_END.test(pieces[pieces.length - 1])) pieces[pieces.length - 1] += " " + s;
        else pieces.push(s);
      }
    }
    for (const p of pieces) if (p.trim()) out.push({ text: p.trim(), lineText: line, line: lineNo, isBullet, checkbox });
  }
  return out;
}

const CATEGORY_RULES = [
  ["exam", /\b(exams?|midterms?|finals|quiz(?:zes)?|tests?)\b/i],
  ["application", /\b(apply|applications?|register|registration|enrol+(?:ment)?|scholarships?|résumé|resume|cover letter|rsvp|sign[- ]?up)\b/i],
  ["payment", /\b(pay|paid|payments?|invoices?|tuition|rent|bills?|renew(?:al)?|subscriptions?|amount due|fee)\b|\$\s?\d/i],
  ["assignment", /\b(assignments?|homework|hw\s*\d*|problem sets?|psets?|essays?|papers?|reports?|projects?|labs?|drafts?|submission|submit|presentations?|deliverables?|proposals?|deck|thesis|chapters?|slides)\b/i],
  ["meeting", /\b(meetings?|calls?|sync|stand-?ups?|interviews?|office hours|sessions?|lectures?|class(?:es)?|webinars?|1:1|demo|workshops?|orientation)\b/i],
];
const EFFORT_DAYS = { exam: 5, assignment: 3, application: 2, payment: 0, meeting: 0, task: 1 };
const CATEGORY_WEIGHT = { exam: 40, application: 35, payment: 30, assignment: 30, meeting: 15, task: 15 };
// A sentence that starts with something to do is a task, even if it mentions a meeting or a demo.
const ACTION_START = /^(?:update|write|draft|finish|prepare|review|send|book|fix|email|ship|create|build|complete|read|study|follow up|reach out|share|schedule|confirm|order|buy|clean|plan|set up|organi[sz]e|check|call|ask)\b/i;

function categorize(text, title) {
  let cat = "task";
  for (const [c, re] of CATEGORY_RULES) if (re.test(text)) { cat = c; break; }
  if ((cat === "meeting" || cat === "assignment") && ACTION_START.test(title || "")) {
    // "Book the meeting room" is a task; "Draft the proposal" is still an assignment.
    if (cat === "meeting") cat = "task";
  }
  return cat;
}

const ACTION_RE = /\b(todo|to-do|action item|need to|needs to|must|don'?t forget|remember to|make sure|follow up|please)\b/i;
const RECURRING_RE = /\b(every|each|weekly|daily|office hours|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|mon[-–]fri)\b/i;
const NOT_NAMES = /^(We|You|They|I|He|She|It|Please|Team|Everyone|All|How|What|When|Where|Why|Who|Time|Need|Want|Remember|Ready|Make|Note|Reminder|Plan|Next|Goal|Agenda|Week|Today|Tomorrow|Subject|Instructor|Grading|Responsibilities|Qualifications|Decisions|Attendees)$/;
const LEADING_JUNK = /^(?:and|also|then|plus|reminder|note|nb|fyi|pls|please|important|heads up|ps|don'?t forget to|remember to|make sure (?:to|you)|need to|we need to|you need to|can (?:someone|you)|the)\b[\s:,!.\-–—]*/i;
const TRAILING_JUNK = /[\s,;:·\-–—(.!?]*\b(?:due|by|on|before|until|no later than|deadline(?: is)?|at|is|are|the|from|for|of|closes?|ends?|starts?|opens?|and|run|runs|happens?|takes? place|will be|scheduled(?: for)?|is set for|in|within|after)\s*$/i;
const WANT_PREFIX = /^(?:[A-Z][a-z]+\s+)?(?:wants?|needs?|asked for|requires?|expects?)\s+(?:the\s+|a\s+|an\s+|us to\s+|you to\s+)?/i;

function cleanTitle(s) {
  let t = s.replace(/\s+/g, " ").replace(/(?:\s*·\s*)+/g, " · ").trim();
  for (let i = 0; i < 8; i++) {
    const before = t;
    t = t.replace(/^[\s·,;:.\-–—)|]+|[\s·,;:\-–—(|.!?]+$/g, "").replace(LEADING_JUNK, "").replace(TRAILING_JUNK, "").replace(/^week\s*\d+\b/i, "").trim();
    if (t === before) break;
  }
  t = t.replace(/\s+due\s*(?=\()/i, " ").replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").trim();
  if (t.length > 110) t = t.slice(0, 107).replace(/\s+\S*$/, "") + "…";
  return t ? t[0].toUpperCase() + t.slice(1) : "";
}

function findOwner(text) {
  const at = text.match(/(?:^|\s)@([A-Za-z][\w-]{1,30})/);
  if (at) return at[1][0].toUpperCase() + at[1].slice(1);
  const named = text.match(/^([A-Z][a-z]+)(?:\s+(?:will|to|needs to|should)\s+|:\s+)[a-z]/);
  if (named && !NOT_NAMES.test(named[1])) return named[1];
  const owner = text.match(/\b(?:owner|assignee)\s*[:\-]\s*([A-Z][a-z]+)/);
  return owner ? owner[1] : null;
}

// Removes who/what labels so the title reads as the thing to do: "Leo to finish X" -> "Finish X".
function stripPrefixes(s, owner) {
  let t = s.trim().replace(/(?:^|\s)@[A-Za-z][\w-]*/g, " ").trim();
  if (owner) t = t.replace(new RegExp(`^${owner}(?:\\s+(?:will|to|needs to|should)\\s+|\\s*:\\s*)`, "i"), "");
  const label = t.match(/^([A-Za-z][\w '’-]{0,30}):\s+(.*)$/);
  if (label && label[2].split(/\s+/).length >= 2) t = label[2];
  return t.replace(WANT_PREFIX, "");
}

function buildTitle(chunk, owner) {
  return cleanTitle(stripPrefixes(cleanTitle(chunk), owner));
}

function extractTasks(text, today, { dayFirst = false } = {}) {
  const tasks = [];
  const segs = segments(text);
  for (const seg of segs) {
    let dates = findDates(seg.text, today, { dayFirst });
    if (RECURRING_RE.test(seg.text)) dates = dates.filter((d) => !d.weak);
    const owner = findOwner(seg.text);
    if (dates.length === 0) {
      if (seg.checkbox || ACTION_RE.test(seg.text) || (seg.isBullet && owner)) {
        if (RECURRING_RE.test(seg.text) && !seg.checkbox) continue;
        const title = buildTitle(seg.text.replace(/^(?:todo|to-do|action items?)\s*[:\-]\s*/i, ""), owner);
        if (title.length >= 4) tasks.push({ title, due_date: null, due_time: null, end_date: null, owner, category: categorize(seg.text, title), source: seg.text, context: seg.lineText, line: seg.line });
      }
      continue;
    }
    const time = findTime(seg.text);
    const letters = (s) => s.replace(/[^a-z]/gi, "").length;
    const dateFirst = letters(cleanTitle(seg.text.slice(0, dates[0].start))) < 3;
    dates.forEach((d, i) => {
      // One date: the sentence minus the date names the task, cut at a following clause
      // ("Registration closes Dec 9, so please register" -> "Registration closes").
      // Several dates ("Draft due Oct 3, final due Oct 17"): the text between the previous date and
      // this one names it; for date-first layouts ("Sep 12 – Quiz 1, Sep 26 – Quiz 2") the text after.
      let chunk;
      if (dates.length === 1) {
        const before = seg.text.slice(0, d.start);
        const after = seg.text.slice(d.end);
        const clause = /^\s*(?:[,;–—]|\.\s|$)|^\s*(?:so|and|or|but|then|which|because|if)\b/i.test(after);
        chunk = letters(cleanTitle(before)) >= 6 && clause ? before : before + " " + after;
      } else {
        const before = seg.text.slice(i === 0 ? 0 : dates[i - 1].end, d.start);
        const after = seg.text.slice(d.end, i + 1 < dates.length ? dates[i + 1].start : seg.text.length);
        chunk = dateFirst ? after : before;
      }
      if (time) chunk = chunk.replace(time.text, " ");
      chunk = chunk.replace(/\b(?:at|@)\s*$/i, "");
      let title = buildTitle(chunk, owner);
      if (letters(title) < 3) title = buildTitle(seg.text.replace(d.text, " "), owner) || "Deadline";
      tasks.push({
        title,
        due_date: d.date,
        due_time: time ? time.time : null,
        end_date: d.end_date || null,
        owner,
        category: categorize(seg.text, title),
        source: seg.text,
        context: seg.lineText,
        line: seg.line,
        date_text: d.text,
      });
    });
  }
  // Same title + same date mentioned twice in one document is one task.
  const seen = new Set();
  return tasks.filter((t) => {
    const k = dedupeKey(t);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function dedupeKey(t) {
  const norm = t.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return `${norm}|${t.due_date || "none"}`;
}

// ---------- Planning ----------

const BOOST_RE = [
  [/\b(final|midterm|capstone|thesis)\b/i, 10],
  [/\b(urgent|asap|important|mandatory|required|critical)\b/i, 10],
  [/\b(no extensions?|hard deadline|late penalty|will not be accepted|firm)\b/i, 12],
];

function plan(tasks, today, holidays = []) {
  const holidayByDate = new Map(holidays.map((h) => [h.date, h.name]));
  const perDay = new Map();
  for (const t of tasks) if (t.due_date) perDay.set(t.due_date, (perDay.get(t.due_date) || 0) + 1);

  const planned = tasks.map((t) => {
    const flags = [];
    let score = CATEGORY_WEIGHT[t.category];
    let effort = EFFORT_DAYS[t.category];
    if (/\b(final project|capstone|thesis|portfolio)\b/i.test(t.source)) effort = Math.max(effort, 7);
    let startBy = null;
    let daysLeft = null;
    if (t.due_date) {
      daysLeft = daysBetween(today, t.due_date);
      if (daysLeft < 0) {
        flags.push({ kind: "passed", text: `Date already passed (${-daysLeft} day${daysLeft === -1 ? "" : "s"} ago)` });
        score -= 100;
      } else if (daysLeft === 0) score += 45;
      else if (daysLeft === 1) score += 40;
      else if (daysLeft <= 3) score += 30;
      else if (daysLeft <= 7) score += 20;
      else if (daysLeft <= 14) score += 10;

      const wd = weekday(t.due_date);
      if (wd === 0 || wd === 6) flags.push({ kind: "weekend", text: "Falls on a weekend" });
      if (holidayByDate.has(t.due_date)) flags.push({ kind: "holiday", text: `Falls on ${holidayByDate.get(t.due_date)}, so confirm the deadline and expect offices to be closed` });
      if (perDay.get(t.due_date) >= 2) flags.push({ kind: "crunch", text: `Crunch day: ${perDay.get(t.due_date)} things due` });

      if (effort > 0 && daysLeft >= 0) {
        startBy = addDays(t.due_date, -effort);
        // Work back past weekends/holidays so the start day is a real working day.
        let guard = 0;
        while ((holidayByDate.has(startBy) || weekday(startBy) === 0 || weekday(startBy) === 6) && guard++ < 7) startBy = addDays(startBy, -1);
        if (startBy < today) {
          startBy = today;
          if (daysLeft < effort) flags.push({ kind: "tight", text: `Tight: ${daysLeft} day${daysLeft === 1 ? "" : "s"} left for ~${effort} days of work, so start today` });
        }
      }
    } else {
      flags.push({ kind: "undated", text: "No date found, so pick one" });
    }
    for (const [re, pts] of BOOST_RE) if (re.test(t.context || t.source)) score += pts;
    score = Math.max(0, Math.min(100, score));
    const priority = score >= 60 ? "high" : score >= 40 ? "medium" : "low";
    return { ...t, score, priority, start_by: startBy, days_left: daysLeft, effort_days: effort, flags, dedupe_key: dedupeKey(t), first_step: firstStep(t) };
  });
  planned.sort((a, b) => b.score - a.score || (a.due_date || "9999").localeCompare(b.due_date || "9999"));
  return planned;
}

function firstStep(t) {
  switch (t.category) {
    case "exam": return "List the topics covered and do one timed practice set.";
    case "assignment": return "Open the brief, list the deliverables, and draft an outline.";
    case "application": return "Gather the documents it asks for and tailor your résumé.";
    case "payment": return "Check the amount and pay it, or set up autopay.";
    case "meeting": return "Add it to your calendar and note one question to bring.";
    default:
      if (ACTION_START.test(t.title) && t.title.length <= 80) return `Block 15 minutes to ${t.title[0].toLowerCase()}${t.title.slice(1)}.`;
      return "Spend 10 minutes deciding the very next action.";
  }
}

module.exports = { findDates, findTime, classify, segments, extractTasks, plan, cleanTitle, dedupeKey, addDays, daysBetween, weekday, DOC_LABELS };
