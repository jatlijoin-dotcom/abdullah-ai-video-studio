'use strict';
/**
 * db.js — SQLite storage (Node's built-in `node:sqlite`, no native build).
 *
 * Why node:sqlite instead of better-sqlite3: better-sqlite3 needs a native
 * compile step (node-gyp) that fails in restricted sandboxes and on some
 * free hosting tiers. `node:sqlite` (Node >= 22) is the same SQLite engine,
 * zero native dependencies, and the on-disk file is a standard SQLite
 * database — you can open it with any SQLite tool. Swapping to
 * better-sqlite3 later is a one-file change (same SQL, same tables).
 *
 * Tables: projects, scenes, characters, jobs, settings.
 */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DB_PATH = path.join(__dirname, '..', 'storage', 'studio.db');

let db = null;

function getDbPath() {
  return process.env.DATABASE_PATH
    ? path.resolve(process.env.DATABASE_PATH)
    : DEFAULT_DB_PATH;
}

/** Open (and create) the database, run migrations, return the handle. */
function initDb() {
  if (db) return db;
  const dbPath = getDbPath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  migrate(db);
  return db;
}

function migrate(d) {
  d.exec(`
    CREATE TABLE IF NOT EXISTS characters (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      image_path TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('realistic', 'cartoon')),
      duration_seconds INTEGER NOT NULL CHECK (duration_seconds IN (8, 30, 60)),
      aspect TEXT NOT NULL CHECK (aspect IN ('9:16', '16:9')),
      quality TEXT NOT NULL CHECK (quality IN ('720p', '1080p', '4K')),
      language TEXT NOT NULL CHECK (language IN ('ur', 'hi', 'en')),
      voiceover INTEGER NOT NULL DEFAULT 1,
      music INTEGER NOT NULL DEFAULT 1,
      character_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      demo INTEGER NOT NULL DEFAULT 0,
      output_path TEXT,
      demo_output_path TEXT,
      upscaled_4k INTEGER NOT NULL DEFAULT 0,
      storyboard_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scenes (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL,
      start_sec REAL NOT NULL,
      end_sec REAL NOT NULL,
      setting TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL DEFAULT '',
      camera_movement TEXT NOT NULL DEFAULT '',
      transition TEXT NOT NULL DEFAULT 'cut',
      narration TEXT NOT NULL DEFAULT '',
      video_prompt TEXT NOT NULL DEFAULT '',
      negative_prompt TEXT NOT NULL DEFAULT '',
      clip_path TEXT,
      clip_status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      UNIQUE (project_id, idx)
    );

    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'queued',
      progress INTEGER NOT NULL DEFAULT 0,
      current_step TEXT NOT NULL DEFAULT 'queued',
      error TEXT,
      retries INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS provider_usage (
      id TEXT PRIMARY KEY, provider TEXT NOT NULL, job_id TEXT,
      generations INTEGER NOT NULL DEFAULT 1, outcome TEXT NOT NULL DEFAULT 'attempt',
      month TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS paid_approvals (
      id TEXT PRIMARY KEY, job_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT,
      duration_seconds INTEGER NOT NULL, quality TEXT NOT NULL,
      cost_usd REAL, cost_pkr INTEGER, token_hash TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', expires_at TEXT NOT NULL,
      approved_at TEXT, consumed_at TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  // Seed default settings (only if the table is empty).
  const count = d.prepare('SELECT COUNT(*) AS c FROM settings').get().c;
  if (count === 0) {
    const now = new Date().toISOString();
    const seed = d.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)'
    );
    // Default provider kabhi ghair-configured nahi: DEFAULT_PROVIDER sirf
    // tab jab us ki key set ho, warna pehla generative, warna auto (picture band).
    seed.run('provider', effectiveDefaultProvider(), now);
    seed.run('default_mode', 'cartoon', now);
    seed.run('default_duration_seconds', '60', now);
    seed.run('default_aspect', '9:16', now);
    seed.run('default_quality', '1080p', now);
    seed.run('default_language', 'ur', now);
    seed.run('narrator_voice_provider', 'google-tts', now);
    seed.run('narrator_voice_id', '', now);
  }

  // Migrations for databases created by older versions:
  // - characters: per-character voice fields (voice_provider / voice_id / voice_name).
  const charCols = d.prepare('PRAGMA table_info(characters)').all().map((c) => c.name);
  if (!charCols.includes('voice_provider')) d.exec("ALTER TABLE characters ADD COLUMN voice_provider TEXT");
  if (!charCols.includes('voice_id')) d.exec("ALTER TABLE characters ADD COLUMN voice_id TEXT");
  if (!charCols.includes('voice_name')) d.exec("ALTER TABLE characters ADD COLUMN voice_name TEXT");
  // - settings: narrator voice keys (seeded above for new DBs).
  const setRows = d.prepare('SELECT key FROM settings').all().map((r) => r.key);
  const now2 = new Date().toISOString();
  const seed2 = d.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
  if (!setRows.includes('narrator_voice_provider')) seed2.run('narrator_voice_provider', 'google-tts', now2);
  if (!setRows.includes('narrator_voice_id')) seed2.run('narrator_voice_id', '', now2);
  // - purana default 'veo' (dead) ya ghair-configured 'omni' (Gemini key
  //   set nahi) — dono ko effective configured provider par le jao.
  //   Yahi Settings mein "Default provider: omni / Configured: No" wala bug tha.
  const provRow = d.prepare("SELECT value FROM settings WHERE key = 'provider'").get();
  if (!provRow || !providerIsConfigured(provRow.value)) {
    const eff = effectiveDefaultProvider();
    d.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES ('provider', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).run(eff, new Date().toISOString());
  }
  const jobCols = d.prepare('PRAGMA table_info(jobs)').all().map((c) => c.name);
  if (!jobCols.includes('provider_used')) d.exec("ALTER TABLE jobs ADD COLUMN provider_used TEXT");
  // - 8 second test video: purani projects table ka CHECK (30,60) tha,
  //   usay (8,30,60) par rebuild karo (data mehfooz rehta hai).
  const projSql = d.prepare(
    "SELECT sql FROM sqlite_master WHERE type='table' AND name='projects'"
  ).get();
  if (projSql && !/duration_seconds IN \(8, 30, 60\)/.test(projSql.sql)) {
    d.exec('PRAGMA foreign_keys = OFF;');
    d.exec(`CREATE TABLE projects_new (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('realistic', 'cartoon')),
      duration_seconds INTEGER NOT NULL CHECK (duration_seconds IN (8, 30, 60)),
      aspect TEXT NOT NULL CHECK (aspect IN ('9:16', '16:9')),
      quality TEXT NOT NULL CHECK (quality IN ('720p', '1080p', '4K')),
      language TEXT NOT NULL CHECK (language IN ('ur', 'hi', 'en')),
      voiceover INTEGER NOT NULL DEFAULT 1,
      music INTEGER NOT NULL DEFAULT 1,
      character_id TEXT REFERENCES characters(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      demo INTEGER NOT NULL DEFAULT 0,
      output_path TEXT,
      demo_output_path TEXT,
      upscaled_4k INTEGER NOT NULL DEFAULT 0,
      storyboard_json TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );`);
    d.exec('INSERT INTO projects_new SELECT * FROM projects;');
    d.exec('DROP TABLE projects;');
    d.exec('ALTER TABLE projects_new RENAME TO projects;');
    d.exec('PRAGMA foreign_keys = ON;');
  }
}

/** Provider configured hai ya nahi — sirf env keys dekhta hai, key kabhi return nahi karta. */
function providerIsConfigured(name) {
  switch (name) {
    case 'omni': return Boolean(process.env.GOOGLE_GEMINI_API_KEY);
    case 'veo-ga': return Boolean(process.env.GOOGLE_CLOUD_PROJECT && process.env.GOOGLE_APPLICATION_CREDENTIALS && process.env.VEO_GA_GCS_BUCKET);
    case 'runway': return Boolean(process.env.RUNWAY_API_KEY);
    case 'kling': return Boolean(process.env.KLING_API_KEY);
    case 'luma': return Boolean(process.env.LUMA_API_KEY);
    case 'rapidapi-runway': return Boolean(process.env.RAPIDAPI_KEY);
    case 'hf-zerogpu': return Boolean(process.env.HF_TOKEN);
    case 'free-moving-video': return Boolean(process.env.HF_TOKEN);
    case 'free-ai-image': return false; // BAND: picture animated, Completed kabhi nahi
    case 'local-animated': return false; // BAND: picture animated, Completed kabhi nahi
    default: return false;
  }
}

function effectiveDefaultProvider() {
  const wanted = process.env.DEFAULT_PROVIDER;
  if (wanted && providerIsConfigured(wanted)) return wanted;
  for (const name of ['rapidapi-runway', 'hf-zerogpu', 'free-moving-video', 'omni', 'veo-ga', 'runway', 'kling', 'luma']) {
    if (providerIsConfigured(name)) return name;
  }
  return 'auto'; // koi generative nahi to Auto (job Failed hoga) — picture fallback band
}

/** Close the database (used on graceful shutdown). */
function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

function nowIso() {
  return new Date().toISOString();
}

module.exports = { initDb, getDbPath, closeDb, nowIso, providerIsConfigured, effectiveDefaultProvider };
