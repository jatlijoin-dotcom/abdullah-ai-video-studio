'use strict';
/** routes/platform.js — auth, profile, credits, plans, super admin. */
const express = require('express');
const crypto = require('crypto');
const { initDb, nowIso } = require('../db');
const P = require('../platform');
const router = express.Router();
const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e || '');

router.post('/auth/register', (req, res) => {
  P.migratePlatform();
  if (P.setting('registration_open', '1') !== '1') return res.status(403).json({ error: 'Registration band hai (beta mode).' });
  const { email, password, name } = req.body || {};
  if (!emailOk(email)) return res.status(400).json({ error: 'Sahi email likhein.' });
  if (!password || password.length < 8) return res.status(400).json({ error: 'Password kam az kam 8 characters.' });
  const db = initDb();
  if (db.prepare('SELECT id FROM users WHERE email=?').get(email.toLowerCase()))
    return res.status(409).json({ error: 'Ye email pehle se registered hai.' });
  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  const isAdmin = count === 0 || (process.env.ADMIN_EMAIL && email.toLowerCase() === process.env.ADMIN_EMAIL.toLowerCase());
  const credits = Number(P.setting('signup_credits', '50')) || 0;
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO users VALUES (?,?,?,?,?,?,?,?,?)')
    .run(id, email.toLowerCase(), String(name || '').slice(0, 80), P.hashPassword(password),
      isAdmin ? 'admin' : 'user', 0, credits, nowIso(), nowIso());
  db.prepare('INSERT INTO credits_ledger VALUES (?,?,?,?,?,?)')
    .run(crypto.randomUUID(), id, credits, 'signup bonus', credits, nowIso());
  P.createSession(res, id); P.audit(id, 'register', email);
  res.status(201).json({ user: P.publicUser(db.prepare('SELECT * FROM users WHERE id=?').get(id)) });
});
router.post('/auth/login', (req, res) => {
  P.migratePlatform();
  const { email, password } = req.body || {};
  const u = initDb().prepare('SELECT * FROM users WHERE email=?').get(String(email || '').toLowerCase());
  if (!u || !P.verifyPassword(String(password || ''), u.password_hash))
    return res.status(401).json({ error: 'Email ya password ghalat hai.' });
  if (u.blocked) return res.status(403).json({ error: 'Account block hai. Admin se rabta karein.' });
  P.createSession(res, u.id); P.audit(u.id, 'login');
  res.json({ user: P.publicUser(u) });
});
router.post('/auth/logout', (req, res) => {
  const token = (req.headers.cookie || '').match(/aivs_session=([^;]+)/);
  if (token) initDb().prepare('DELETE FROM sessions WHERE token_hash=?').run(P.sha(token[1]));
  res.setHeader('Set-Cookie', 'aivs_session=; HttpOnly; Path=/; Max-Age=0');
  res.json({ ok: true });
});
router.get('/auth/me', (req, res) => res.json({ user: P.publicUser(req.user) }));
router.post('/auth/forgot', (req, res) => {
  const u = initDb().prepare('SELECT * FROM users WHERE email=?').get(String((req.body || {}).email || '').toLowerCase());
  let devToken = null;
  if (u) {
    devToken = crypto.randomBytes(24).toString('hex');
    initDb().prepare('INSERT INTO password_resets VALUES (?,?,?,?,?)')
      .run(P.sha(devToken), u.id, new Date(Date.now() + 3600e3).toISOString(), 0, nowIso());
    P.audit(u.id, 'password_reset_requested');
  }
  // Email sending needs SMTP config; token sirf tab dikhta hai jab owner
  // ne ALLOW_DEV_RESET=true rakha ho (personal beta). Warna generic jawab.
  res.json({ ok: true, message: 'Agar email registered hai to reset link bheja gaya hai.',
    ...(process.env.ALLOW_DEV_RESET === 'true' && devToken ? { devResetToken: devToken } : {}) });
});
router.post('/auth/reset', (req, res) => {
  const { token, password } = req.body || {};
  if (!password || password.length < 8) return res.status(400).json({ error: 'Password kam az kam 8 characters.' });
  const row = initDb().prepare('SELECT * FROM password_resets WHERE token_hash=? AND used=0 AND expires_at>?')
    .get(P.sha(String(token || '')), nowIso());
  if (!row) return res.status(400).json({ error: 'Reset token ghalat ya expire ho gaya.' });
  initDb().prepare('UPDATE users SET password_hash=?, updated_at=? WHERE id=?').run(P.hashPassword(password), nowIso(), row.user_id);
  initDb().prepare('UPDATE password_resets SET used=1 WHERE token_hash=?').run(row.token_hash);
  initDb().prepare('DELETE FROM sessions WHERE user_id=?').run(row.user_id);
  res.json({ ok: true });
});
router.post('/profile', P.requireAuth, (req, res) => {
  const name = String((req.body || {}).name || '').slice(0, 80);
  initDb().prepare('UPDATE users SET name=?, updated_at=? WHERE id=?').run(name, nowIso(), req.user.id);
  res.json({ user: P.publicUser(initDb().prepare('SELECT * FROM users WHERE id=?').get(req.user.id)) });
});
router.get('/credits', P.requireAuth, (req, res) => {
  const history = initDb().prepare('SELECT delta, reason, balance_after, created_at FROM credits_ledger WHERE user_id=? ORDER BY created_at DESC LIMIT 50').all(req.user.id);
  res.json({ credits: req.user.credits, history });
});
router.get('/plans', (req, res) => res.json({ beta: true, plans: [
  { id: 'free', name: 'Free Beta', pricePkr: 0, credits: Number(P.setting('signup_credits', '50')), note: 'Signup par free credits' },
  { id: 'starter', name: 'Starter', pricePkr: 499, credits: 200, note: 'Payment abhi manual/admin se — fake payment nahi' },
  { id: 'pro', name: 'Pro', pricePkr: 1499, credits: 800, note: 'Payment abhi manual/admin se — fake payment nahi' },
], costs: { video8s: 1, video30s: 4, video60s: 8, image: 1, thumbnail: 1, voice: 1, story: 0, editorExport: 1 } }));

/* ---------- Super Admin ---------- */
router.get('/admin/stats', P.requireAdmin, (req, res) => {
  const db = initDb(); const one = (q) => db.prepare(q).get().c;
  res.json({
    users: one('SELECT COUNT(*) c FROM users'), projects: one('SELECT COUNT(*) c FROM projects'),
    jobs: one('SELECT COUNT(*) c FROM jobs'),
    failedJobs: one("SELECT COUNT(*) c FROM jobs WHERE status='failed'"),
    assets: one('SELECT COUNT(*) c FROM assets'),
    creditsOutstanding: one('SELECT COALESCE(SUM(credits),0) c FROM users'),
    registrationOpen: P.setting('registration_open', '1') === '1',
    signupCredits: Number(P.setting('signup_credits', '50')),
    recentAudit: db.prepare('SELECT action, detail, created_at FROM audit_logs ORDER BY created_at DESC LIMIT 30').all(),
    recentJobs: db.prepare('SELECT id, status, provider_used, error, created_at FROM jobs ORDER BY created_at DESC LIMIT 20').all(),
  });
});
router.get('/admin/users', P.requireAdmin, (req, res) =>
  res.json({ users: initDb().prepare('SELECT * FROM users ORDER BY created_at').all().map(P.publicUser) }));
router.post('/admin/users/:id/block', P.requireAdmin, (req, res) => {
  const blocked = (req.body || {}).blocked ? 1 : 0;
  initDb().prepare('UPDATE users SET blocked=? WHERE id=?').run(blocked, req.params.id);
  if (blocked) initDb().prepare('DELETE FROM sessions WHERE user_id=?').run(req.params.id);
  P.audit(req.user.id, blocked ? 'block_user' : 'unblock_user', req.params.id);
  res.json({ ok: true });
});
router.post('/admin/users/:id/credits', P.requireAdmin, (req, res) => {
  try {
    const balance = P.adjustCredits(req.params.id, Number((req.body || {}).delta) || 0, 'admin adjustment');
    P.audit(req.user.id, 'admin_credits', `${req.params.id} -> ${balance}`);
    res.json({ ok: true, balance });
  } catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
router.post('/admin/settings', P.requireAdmin, (req, res) => {
  const b = req.body || {};
  if (b.registrationOpen !== undefined) P.setSetting('registration_open', b.registrationOpen ? '1' : '0');
  if (b.signupCredits !== undefined) P.setSetting('signup_credits', Math.max(0, Number(b.signupCredits) || 0));
  P.audit(req.user.id, 'admin_settings', JSON.stringify(b));
  res.json({ ok: true });
});
module.exports = router;
