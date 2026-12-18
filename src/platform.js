'use strict';
/** platform.js — multi-user accounts, sessions, credits, assets, audit.
 * Passwords: scrypt + per-user salt. Sessions: random token, only its
 * SHA-256 hash is stored; cookie is httpOnly. First registered account
 * (or ADMIN_EMAIL) becomes super admin — no default credentials. */
const crypto = require('crypto');
const { initDb, nowIso } = require('./db');

function migratePlatform() {
  const db = initDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
      blocked INTEGER NOT NULL DEFAULT 0, credits INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS credits_ledger (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, delta INTEGER NOT NULL,
      reason TEXT NOT NULL, balance_after INTEGER NOT NULL, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY, user_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
      file_path TEXT NOT NULL, mime TEXT NOT NULL DEFAULT 'application/octet-stream',
      created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY, user_id TEXT, action TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS password_resets (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at TEXT NOT NULL,
      used INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS platform_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  for (const t of ['projects', 'characters']) {
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (!cols.includes('user_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN user_id TEXT`);
  }
  const seed = db.prepare('INSERT OR IGNORE INTO platform_settings (key, value) VALUES (?, ?)');
  seed.run('registration_open', process.env.REGISTRATION_OPEN || '1');
  seed.run('signup_credits', process.env.SIGNUP_CREDITS || '50');
  seed.run('beta_mode', '1');
  return db;
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
}
function verifyPassword(pw, stored) {
  const [salt, hash] = String(stored || '').split(':');
  if (!salt || !hash) return false;
  const calc = crypto.scryptSync(pw, salt, 64);
  const orig = Buffer.from(hash, 'hex');
  return calc.length === orig.length && crypto.timingSafeEqual(calc, orig);
}
function publicUser(u) {
  return u && { id: u.id, email: u.email, name: u.name, role: u.role, blocked: !!u.blocked, credits: u.credits, createdAt: u.created_at };
}
function audit(userId, action, detail = '') {
  try { initDb().prepare('INSERT INTO audit_logs VALUES (?,?,?,?,?)').run(crypto.randomUUID(), userId || null, action, String(detail).slice(0, 500), nowIso()); } catch (_) {}
}
function setting(key, fallback) {
  const r = initDb().prepare('SELECT value FROM platform_settings WHERE key=?').get(key);
  return r ? r.value : fallback;
}
function setSetting(key, value) {
  initDb().prepare('INSERT INTO platform_settings VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}
function adjustCredits(userId, delta, reason) {
  const db = initDb();
  const u = db.prepare('SELECT credits FROM users WHERE id=?').get(userId);
  if (!u) throw new Error('User not found');
  const next = u.credits + delta;
  if (next < 0) { const e = new Error('Credits khatam hain. Admin se credits lein ya plan upgrade karein.'); e.status = 402; throw e; }
  db.prepare('UPDATE users SET credits=?, updated_at=? WHERE id=?').run(next, nowIso(), userId);
  db.prepare('INSERT INTO credits_ledger VALUES (?,?,?,?,?,?)').run(crypto.randomUUID(), userId, delta, reason, next, nowIso());
  return next;
}
/** Charge a logged-in user; guests (owner personal mode) are not charged. */
function charge(req, amount, reason) {
  if (!req.user || amount <= 0) return null;
  return adjustCredits(req.user.id, -amount, reason);
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function attachUser(req, res, next) {
  try {
    migratePlatform();
    const token = parseCookies(req).aivs_session || (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (token) {
      const row = initDb().prepare(
        `SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id
         WHERE s.token_hash=? AND s.expires_at>?`).get(sha(token), nowIso());
      if (row && !row.blocked) req.user = row;
    }
  } catch (_) {}
  next();
}
function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Login lazmi hai.' });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user || req.user.role !== 'admin') return res.status(403).json({ error: 'Sirf Super Admin.' });
  next();
}
function createSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const exp = new Date(Date.now() + 30 * 864e5).toISOString();
  initDb().prepare('INSERT INTO sessions VALUES (?,?,?,?)').run(sha(token), userId, exp, nowIso());
  res.setHeader('Set-Cookie', `aivs_session=${token}; HttpOnly; Path=/; Max-Age=${30 * 86400}; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
  return token;
}
module.exports = { migratePlatform, hashPassword, verifyPassword, publicUser, audit, setting, setSetting, adjustCredits, charge, attachUser, requireAuth, requireAdmin, createSession, sha };
