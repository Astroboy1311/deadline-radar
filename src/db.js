// Database layer. One set of SQL, two drivers:
//  - DATABASE_URL set (Replit PostgreSQL, production) -> node-postgres pool
//  - otherwise (local dev / tests)                     -> PGlite, an embedded Postgres saved to ./data
const path = require("path");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS runs (
  id           TEXT PRIMARY KEY,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ,
  status       TEXT NOT NULL,              -- running | succeeded | failed
  input        TEXT NOT NULL,
  input_hash   TEXT NOT NULL,
  options      JSONB NOT NULL,
  doc_type     TEXT,
  failed_step  TEXT,
  error        TEXT,
  summary      JSONB,
  ics          TEXT
);
CREATE TABLE IF NOT EXISTS run_steps (
  run_id       TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  step         TEXT NOT NULL,
  status       TEXT NOT NULL,              -- succeeded | fallback | skipped | failed
  attempts     INTEGER NOT NULL DEFAULT 0,
  output       JSONB,
  duration_ms  INTEGER,
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, step)
);
CREATE TABLE IF NOT EXISTS run_events (
  run_id       TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,
  at           TIMESTAMPTZ NOT NULL,
  step         TEXT NOT NULL,
  status       TEXT NOT NULL,
  detail       JSONB,
  PRIMARY KEY (run_id, seq)
);
CREATE TABLE IF NOT EXISTS tasks (
  id           SERIAL PRIMARY KEY,
  dedupe_key   TEXT NOT NULL UNIQUE,
  title        TEXT NOT NULL,
  due_date     TEXT,
  due_time     TEXT,
  category     TEXT NOT NULL,
  priority     TEXT NOT NULL,
  score        INTEGER NOT NULL,
  start_by     TEXT,
  owner        TEXT,
  first_step   TEXT,
  flags        JSONB NOT NULL DEFAULT '[]',
  source_run   TEXT,
  done         BOOLEAN NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS holidays_cache (
  country      TEXT NOT NULL,
  year         INTEGER NOT NULL,
  data         JSONB NOT NULL,
  fetched_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (country, year)
);
CREATE INDEX IF NOT EXISTS runs_created_idx ON runs (created_at DESC);
`;

async function connect({ url = process.env.DATABASE_URL, dataDir } = {}) {
  let driver;
  if (url) {
    const { Pool } = require("pg");
    const ssl = /sslmode=disable|localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false };
    const pool = new Pool({ connectionString: url, ssl, max: 5 });
    driver = {
      kind: "postgres",
      query: (text, params) => pool.query(text, params),
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const result = await fn({ query: (t, p) => client.query(t, p) });
          await client.query("COMMIT");
          return result;
        } catch (err) {
          await client.query("ROLLBACK").catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  } else {
    let PGlite;
    try {
      ({ PGlite } = await import("@electric-sql/pglite"));
    } catch {
      throw new Error("No DATABASE_URL is set and embedded Postgres isn't installed. Add a PostgreSQL database (Replit: Tools → Database) or run npm install.");
    }
    const dir = dataDir === ":memory:" ? undefined : dataDir || path.join(__dirname, "..", "data", "pg");
    if (dir) require("fs").mkdirSync(path.dirname(dir), { recursive: true });
    const pg = dir ? new PGlite(dir) : new PGlite();
    await pg.waitReady;
    driver = {
      kind: "pglite",
      query: (text, params) => pg.query(text, params),
      tx: (fn) => pg.transaction((t) => fn({ query: (q, p) => t.query(q, p) })),
      close: () => pg.close(),
    };
  }
  for (const stmt of SCHEMA.split(";").map((s) => s.trim()).filter(Boolean)) {
    await driver.query(stmt);
  }
  return driver;
}

module.exports = { connect };
