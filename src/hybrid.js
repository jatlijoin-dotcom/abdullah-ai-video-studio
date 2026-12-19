'use strict';
/** hybrid.js — Free-first + Paid-approval gate (backend enforced).
 * Free: rapidapi-runway (free plan quota), local-animated ($0, animated picture, NOT generative).
 * Paid: omni, veo-ga, runway, kling, luma — kabhi automatic nahi.
 * Paid approval: ek job ke liye, token hash DB mein, expiry, single-use (consumed).
 * Token sirf create response mein ek dafa frontend ko milta hai; DB mein hash hai.
 */
const crypto = require('node:crypto');
const { initDb, nowIso } = require('./db');
const { CAPABILITIES, isConfigured, providerAvailability, estimateCost, RAPIDAPI_MONTHLY_LIMIT } = require('./providers');

const FREE_PROVIDERS = ['rapidapi-runway', 'hf-zerogpu', 'free-moving-video', 'free-ai-image', 'local-animated'];
const GENERATIVE_FREE = ['rapidapi-runway', 'hf-zerogpu', 'free-moving-video']; // asli moving video; baaki animated tasveer, sirf user khud chunay to
const PAID_PROVIDERS = ['omni', 'veo-ga', 'runway', 'kling', 'luma'];
const isPaidProvider = (n) => PAID_PROVIDERS.includes(n);
const isFreeProvider = (n) => FREE_PROVIDERS.includes(n);
const APPROVAL_TTL_MS = 30 * 60 * 1000;

function monthKey(d = new Date()) { return d.toISOString().slice(0, 7); }
function recordUsage(provider, jobId, generations = 1, outcome = 'attempt') {
  try {
    initDb().prepare('INSERT INTO provider_usage (id,provider,job_id,generations,outcome,month,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(crypto.randomUUID(), provider, jobId || null, generations, outcome, monthKey(), nowIso());
  } catch (_) {}
}
function usageThisMonth(provider) {
  try {
    const r = initDb().prepare("SELECT COALESCE(SUM(generations),0) AS n FROM provider_usage WHERE provider=? AND month=? AND outcome IN ('attempt','success','quota_exceeded')").get(provider, monthKey());
    return r ? r.n : 0;
  } catch (_) { return 0; }
}
function freeStatus() {
  return FREE_PROVIDERS.map((name) => {
    const cap = CAPABILITIES[name];
    const used = usageThisMonth(name);
    const limit = name === 'rapidapi-runway' ? RAPIDAPI_MONTHLY_LIMIT : null;
    return {
      name, label: cap.label, model: cap.model, tier: 'free',
      generative: GENERATIVE_FREE.includes(name),
      generativeVideo: GENERATIVE_FREE.includes(name),
      aiVisual: name === 'rapidapi-runway' || name === 'free-ai-image',
      ...providerAvailability(name),
      monthlyLimit: limit,
      usedThisMonthOnThisWebsite: used,
      remainingFreeCredits: name === 'free-ai-image' ? 'free, rate-limited (1 image/45s per network)'
        : name === 'local-animated' ? 'unlimited (local server compute, non-generative)'
        : (name === 'hf-zerogpu' || name === 'free-moving-video') ? 'HF account ZeroGPU quota (HF_TOKEN lazmi; unlimited nahi)'
        : Math.max(0, limit - used),
      remainingNote: name === 'free-ai-image' ? 'Free AI visual: har scene ki asal AI tasveer animated; generative motion nahi. Rate limit 1 image/45s per network.'
        : name === 'local-animated' ? 'Local engine: sirf reference tasveer ke saath; tasveer ke baghair gradient video band hai.'
        : (name === 'hf-zerogpu' || name === 'free-moving-video') ? 'HF_TOKEN backend env mein lazmi hai. Token honay par bhi rozana ZeroGPU quota khatam ho sakti hai; tab provider cooldown mein jayega aur asal error dikhega.'
        : 'Ye hisaab sirf is website se ki gayi generations ka hai; RapidAPI account ki asal quota bahar ke use se bhi kam ho sakti hai. Quota khatam ho to HTTP 429 aayega.',
      costUsd: 0,
    };
  });
}
function paidStatus() {
  return PAID_PROVIDERS.map((name) => {
    const cap = CAPABILITIES[name];
    return {
      name, label: cap.label, model: cap.model, tier: 'paid', generative: true,
      ...providerAvailability(name),
      rateKnown: Boolean(cap.ratePerSecond),
      costNote: cap.ratePerSecond ? cap.costNote : 'Not Available — verified per-second USD rate nahi hai; qeemat invent nahi ki jayegi aur is provider par paid generation approval se bhi nahi chalegi jab tak rate verify na ho.',
      pricingUrl: cap.pricingUrl, approvalRequired: true,
    };
  });
}
function configuredPaidProviders() { return PAID_PROVIDERS.filter(isConfigured); }
/** Paid candidate: pehla configured paid jis ki qeemat maloom ho, warna pehla configured. */
function paidCandidate() {
  const c = configuredPaidProviders();
  return c.find((n) => CAPABILITIES[n].ratePerSecond) || c[0] || null;
}
const pendingTokens = new Map(); // jobId -> plain token, ek dafa delivery ke liye (DB mein sirf hash)
function takeApprovalToken(jobId){ const t=pendingTokens.get(jobId)||null; pendingTokens.delete(jobId); return t; }
function hashToken(t) { return crypto.createHash('sha256').update(String(t)).digest('hex'); }

/** Ek job ke liye paid approval banao. Token plain sirf yahan return hota hai. */
function createPaidApproval({ jobId, provider, durationSeconds, quality, hasReferenceImage = false }) {
  const cap = CAPABILITIES[provider];
  const est = estimateCost({ provider, quality, durationSeconds, hasReferenceImage });
  const token = crypto.randomBytes(32).toString('hex');
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + APPROVAL_TTL_MS).toISOString();
  initDb().prepare(`INSERT INTO paid_approvals
    (id,job_id,provider,model,duration_seconds,quality,cost_usd,cost_pkr,token_hash,status,expires_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?)`)
    .run(id, jobId, provider, cap ? cap.model : provider, durationSeconds, quality,
      est.videoCostUsd, est.videoCostPkr, hashToken(token), expiresAt, nowIso());
  pendingTokens.set(jobId, token);
  return { approval: publicApproval(getApprovalByJob(jobId)), approvalToken: token, estimate: est };
}
function getApprovalByJob(jobId) {
  try { return initDb().prepare('SELECT * FROM paid_approvals WHERE job_id=? ORDER BY created_at DESC LIMIT 1').get(jobId) || null; }
  catch (_) { return null; }
}
function publicApproval(row) {
  if (!row) return null;
  const cap = CAPABILITIES[row.provider] || {};
  return {
    id: row.id, jobId: row.job_id, provider: row.provider,
    providerLabel: cap.label || row.provider, model: row.model,
    durationSeconds: row.duration_seconds, quality: row.quality,
    costUsd: row.cost_usd, costPkr: row.cost_pkr,
    costDisplay: row.cost_usd === null ? 'Not Available' : `$${row.cost_usd} (approx PKR ${row.cost_pkr})`,
    status: row.status, expiresAt: row.expires_at,
    approvedAt: row.approved_at, consumedAt: row.consumed_at,
    approveButton: 'Approve & Generate Paid Video',
    cancelButton: 'Cancel — No Money Deducted',
  };
}
function verifyToken(row, token) {
  if (!row || !token) return false;
  const a = Buffer.from(row.token_hash); const b = Buffer.from(hashToken(token));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
/** Approve: token + pending + expiry + qeemat maloom. Ek hi dafa. */
function approvePaid(jobId, token) {
  const row = getApprovalByJob(jobId);
  if (!row) return { ok: false, code: 404, error: 'Is job ke liye koi paid approval nahi hai.' };
  if (!verifyToken(row, token)) return { ok: false, code: 403, error: 'Approval token ghalat hai. Paid request nahi bheji gayi.' };
  if (row.status !== 'pending') return { ok: false, code: 409, error: `Approval pehle hi ${row.status} hai — dobara use nahi ho sakta. Nayi video ke liye nayi ijazat chahiye.` };
  if (Date.now() > Date.parse(row.expires_at)) {
    initDb().prepare("UPDATE paid_approvals SET status='expired' WHERE id=?").run(row.id);
    return { ok: false, code: 410, error: 'Approval expire ho gaya. Paid request nahi bheji gayi; dobara generate karke nayi ijazat dein.' };
  }
  if (row.cost_usd === null) return { ok: false, code: 409, error: 'Is provider ki qeemat Not Available hai — baghair maloom qeemat paid generation nahi chalegi.' };
  initDb().prepare("UPDATE paid_approvals SET status='approved', approved_at=? WHERE id=? AND status='pending'").run(nowIso(), row.id);
  return { ok: true, approval: publicApproval(getApprovalByJob(jobId)) };
}
function cancelPaid(jobId, token) {
  const row = getApprovalByJob(jobId);
  if (row && row.status === 'pending' && verifyToken(row, token)) {
    initDb().prepare("UPDATE paid_approvals SET status='cancelled' WHERE id=?").run(row.id);
  }
  return { ok: true, approval: publicApproval(getApprovalByJob(jobId)), message: 'Cancel — No Money Deducted. Koi paid request nahi bheji gayi.' };
}
/**
 * Backend gate: paid provider chalane se PEHLE ye call lazmi hai.
 * Approved approval ko atomically consumed karta hai (single-use).
 */
function consumePaidApproval(jobId, provider) {
  const row = getApprovalByJob(jobId);
  if (!row || row.provider !== provider || row.status !== 'approved') return false;
  if (Date.now() > Date.parse(row.expires_at)) return false;
  const r = initDb().prepare("UPDATE paid_approvals SET status='consumed', consumed_at=? WHERE id=? AND status='approved'").run(nowIso(), row.id);
  return r.changes === 1;
}
function dashboard() {
  const db = initDb();
  const count = (sql) => { try { return db.prepare(sql).get().n; } catch (_) { return 0; } };
  const history = (() => { try {
    return db.prepare(`SELECT j.id,j.project_id,j.status,j.progress,j.current_step,j.error,j.provider_used,j.created_at,p.title,p.duration_seconds,p.quality
      FROM jobs j LEFT JOIN projects p ON p.id=j.project_id ORDER BY j.created_at DESC LIMIT 50`).all()
      .map((r) => ({ jobId: r.id, projectId: r.project_id, title: r.title, status: r.status, progress: r.progress,
        currentStep: r.current_step, error: r.error, providerUsed: r.provider_used,
        publicStatus: require('./queue').PUBLIC_STATUS[r.status] || r.status,
        durationSeconds: r.duration_seconds, quality: r.quality, createdAt: r.created_at }));
  } catch (_) { return []; } })();
  return {
    system: 'Free + Paid Hybrid (free first; paid sirf owner ki ijazat se, har video ke liye alag)',
    freeProviders: freeStatus(),
    paidProviders: paidStatus(),
    googleFlow: { automaticIntegration: false, note: 'Google Flow ka koi haqeeqi/legal automatic API integration is website mein nahi hai — sirf manual copy-paste prompt pack milta hai. Isay fallback nahi kaha jayega.' },
    estimatedVideoCost: { '8s': 'Free provider par $0; paid par provider rate se (estimate endpoint)', '30s': 'Free par $0 (RapidAPI 4 generations / local $0)', '60s': 'Free local $0; RapidAPI 8 generations (free limit 5 se zyada); paid masalan Omni 720p approx $4.20' },
    totalVideosGenerated: count("SELECT COUNT(*) AS n FROM jobs WHERE status='complete'"),
    failedGenerations: count("SELECT COUNT(*) AS n FROM jobs WHERE status='failed'"),
    awaitingPaidApproval: count("SELECT COUNT(*) AS n FROM jobs WHERE status='awaiting_paid_approval'"),
    history,
  };
}
module.exports = { FREE_PROVIDERS, GENERATIVE_FREE, PAID_PROVIDERS, isPaidProvider, isFreeProvider, recordUsage, usageThisMonth,
  freeStatus, paidStatus, configuredPaidProviders, paidCandidate, createPaidApproval, getApprovalByJob,
  publicApproval, takeApprovalToken, approvePaid, cancelPaid, consumePaidApproval, dashboard };
