# DeadlineRadar

Paste anything (a syllabus, an email thread, a job posting, meeting notes) and get every deadline, planned.
DeadlineRadar finds each date and the task behind it, checks public holidays, scores urgency, works back
the day you should start, saves everything, and hands you a calendar file.

A live **How it works** diagram shows every step the server really takes, with real timings, retries,
fallbacks and failures. Every run is recorded and can be replayed at a speed you can follow.

## What it does

| Step | Runs on | What it does |
|---|---|---|
| Receive & validate | Server | Checks the text (max 20,000 chars) and settings |
| Save input | Database | Saves the input **before** any work, so nothing is lost if a later step fails |
| Classify document | Server | Syllabus, email, job posting, meeting notes, bills or general |
| Find dates & tasks | Server | `Oct 3`, `3rd of Jan`, `10/14`, `2026-12-20`, `next Fri`, `in 2 weeks`, `end of month`, ranges, times |
| Public holidays API | Outside service | Nager.Date, with a 4 s timeout, 3 attempts and exponential backoff, cached 7 days |
| AI polish (optional) | Outside service | Tidies titles and suggests first steps, falling back to rules |
| Prioritize & schedule | Server | Urgency score, start-by dates that skip weekends and holidays, crunch days, tight deadlines |
| Save tasks | Database | One transaction, upserted by title and date, so re-runs never duplicate |
| Build calendar file | Server | RFC 5545 `.ics` with deadlines, start reminders and alarms |
| Send plan to page | Page | Streams the result back |

## Failure handling you can watch

Turn on **Chaos mode** in the app to inject real faults (not delays):

- **Flaky network.** The holiday API call fails twice; the step retries with 200 ms → 400 ms backoff and succeeds.
- **Service outage.** Every attempt fails; the step falls back to cached holidays (or runs without them) and the run still finishes, marked as degraded.
- **Crash mid-save.** The process dies halfway through the write. The transaction rolls back, so there is no half-written plan, and the run is marked failed at *Save tasks*. **Resume** restores every finished step from its checkpoint and re-runs only the failed step and those after it.

## Architecture

- **Page:** plain HTML, CSS and JavaScript. It reads an NDJSON event stream with `fetch` and draws the diagram (an SVG lane diagram on desktop, a stacked list on phones).
- **Server:** Node.js and Express. `src/pipeline.js` is the run engine: per-step events, retries, fallbacks, checkpoints and resume.
- **Database:** PostgreSQL (`runs`, `run_steps` checkpoints, `run_events` for replay, `tasks`, `holidays_cache`).
  Uses `DATABASE_URL` in production, or embedded Postgres (PGlite) locally, so the same SQL runs in both.

## Run it

```bash
npm install
npm start          # http://localhost:5000
npm test           # 17 tests: date parsing, planning, and full runs with every chaos mode + resume
```

Optional: set `OPENAI_API_KEY` (or enable Replit AI Integrations) to turn on the AI polish step.

## API

`POST /api/runs` (streams events) · `POST /api/runs/:id/resume` · `GET /api/runs` · `GET /api/runs/:id` ·
`GET /api/runs/:id/calendar.ics` · `GET /api/tasks` · `PATCH /api/tasks/:id` · `GET /healthz`
