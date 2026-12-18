'use strict';
/**
 * routes/generate.js — start a video generation + check job status.
 *
 * POST /api/generate
 *   Body: { prompt, mode, durationSeconds, aspect, quality, language,
 *           voiceover?, music?, characterId? }
 *   Creates the project (with a real storyboard), queues the job and
 *   returns { projectId, jobId, status, demo }.
 *   demo=true means: no provider is configured (or DEMO_MODE is on), so
 *   the job will return a storyboard plan — NOT a video. The response
 *   says so plainly.
 *
 * GET /api/jobs/:id — job status + progress + project summary.
 * GET /api/jobs     — recent jobs.
 */
const express = require('express');
const { initDb } = require('../db');
const { createProject, getProject } = require('../projects');
const queue = require('../queue');
const { isDemoMode, resolveProvider } = require('../jobs');
const { estimateCost, quotaInfo, generationsNeeded } = require('../providers');
const { MODES, LANGUAGES, ASPECTS, DURATIONS } = require('../storyboard');
const hybrid = require('../hybrid');
const { isConfigured } = require('../providers');

const router = express.Router();

const QUALITIES = ['720p', '1080p', '4K'];

function validateGenerateBody(body) {
  const errors = [];
  const b = body || {};
  if (typeof b.prompt !== 'string' || b.prompt.trim().length < 3) {
    errors.push('prompt must be at least 3 characters long');
  }
  if (!MODES.includes(b.mode)) errors.push(`mode must be one of: ${MODES.join(', ')}`);
  if (!DURATIONS.includes(b.durationSeconds)) {
    errors.push(`durationSeconds must be one of: ${DURATIONS.join(', ')}`);
  }
  if (!ASPECTS.includes(b.aspect)) errors.push(`aspect must be one of: ${ASPECTS.join(', ')}`);
  if (!QUALITIES.includes(b.quality)) errors.push(`quality must be one of: ${QUALITIES.join(', ')}`);
  if (!LANGUAGES.includes(b.language)) errors.push(`language must be one of: ${LANGUAGES.join(', ')}`);
  if (b.voiceover !== undefined && typeof b.voiceover !== 'boolean') errors.push('voiceover must be true or false');
  if (b.music !== undefined && typeof b.music !== 'boolean') errors.push('music must be true or false');
  if (b.characterId !== undefined && b.characterId !== null && typeof b.characterId !== 'string') {
    errors.push('characterId must be a string');
  }
  if (b.provider !== undefined && b.provider !== null && b.provider !== 'auto' &&
      ![...hybrid.FREE_PROVIDERS, ...hybrid.PAID_PROVIDERS].includes(b.provider)) {
    errors.push('provider must be auto, a free provider, or a paid provider (paid needs approval)');
  }
  return { errors, b };
}

router.post('/generate', (req, res) => {
  const { errors, b } = validateGenerateBody(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });

  // Character must exist if one was chosen.
  let character = null;
  if (b.characterId) {
    const db = initDb();
    const row = db.prepare('SELECT * FROM characters WHERE id = ?').get(b.characterId);
    if (!row) return res.status(400).json({ error: `Character not found: ${b.characterId}` });
    character = {
      name: row.name,
      description: row.description,
      voice_provider: row.voice_provider || null,
      voice_id: row.voice_id || null,
      voice_name: row.voice_name || null,
    };
  }

  let project;
  try {
    project = createProject({
      prompt: b.prompt,
      mode: b.mode,
      durationSeconds: b.durationSeconds,
      aspect: b.aspect,
      quality: b.quality,
      language: b.language,
      voiceover: b.voiceover !== false,
      music: b.music !== false,
      characterId: b.characterId || null,
      character,
    });
  } catch (err) {
    if (err.code === 'VALIDATION_ERROR') {
      return res.status(400).json({ error: err.message });
    }
    throw err;
  }

  const job = queue.createJob(project.id);
  const resolved = resolveProvider();
  const demo = resolved.demo;
  // Explicit PAID provider: job queue nahi hota — pehle qeemat + ijazat.
  if (b.provider && hybrid.isPaidProvider(b.provider)) {
    if (!isConfigured(b.provider)) {
      queue.updateJob(job.id, { status: 'failed', error: `Paid provider ${b.provider} configured nahi hai (key Render env mein nahi). Koi paid request nahi bheji gayi.` });
      return res.status(409).json({ error: `Paid provider ${b.provider} configured nahi hai. Pehle us ki API key Render Environment Variables mein lagayein. Koi paisa nahi kata.`, projectId: project.id, jobId: job.id });
    }
    const { approval, approvalToken, estimate } = hybrid.createPaidApproval({
      jobId: job.id, provider: b.provider, durationSeconds: b.durationSeconds,
      quality: b.quality, hasReferenceImage: Boolean(b.characterId) });
    hybrid.takeApprovalToken(job.id); // token isi response mein ja raha hai
    queue.updateJob(job.id, { status: 'awaiting_paid_approval', provider_used: b.provider,
      current_step: 'Paid ijazat ka intezaar — baghair Approve koi paid request nahi jayegi' });
    return res.status(202).json({
      projectId: project.id, jobId: job.id, title: project.title,
      status: 'awaiting_paid_approval', approvalRequired: true,
      approval, approvalToken, estimate,
      message: `Free providers pehle istemal hotay hain. Aap ne paid provider chuna hai: ${approval.providerLabel}, model ${approval.model}, ${b.durationSeconds}s, ${b.quality}, qeemat ${approval.costDisplay}. Approve & Generate Paid Video dabayein to hi paid request jayegi; Cancel par koi paisa nahi katega.`,
    });
  }
  if (b.provider && hybrid.isFreeProvider(b.provider)) {
    queue.updateJob(job.id, { provider_used: b.provider });
  }

  // Cost estimate for this video (verified rate card only — never invented).
  // In demo mode the estimate uses the configured provider preference (or omni).
  let estimate = null;
  try {
    const db = initDb();
    const provRow = db.prepare("SELECT value FROM settings WHERE key = 'provider'").get();
    const estProvider = resolved.providerName; // hamesha effective/configured
    estimate = estimateCost({
      provider: estProvider,
      quality: b.quality,
      durationSeconds: b.durationSeconds,
      hasReferenceImage: Boolean(b.characterId),
    });
  } catch (_) {
    estimate = null;
  }

  const quota = quotaInfo(resolved.providerName, b.durationSeconds);
  res.status(202).json({
    generationsNeeded: generationsNeeded(b.durationSeconds),
    quota,
    quotaWarning: quota ? quota.warning : null,
    projectId: project.id,
    jobId: job.id,
    title: project.title,
    status: job.status,
    demo,
    providerName: demo ? null : resolved.providerName,
    demoReason: demo ? resolved.reason : null,
    estimatedCostUsd: estimate ? estimate.videoCostUsd : null,
    estimatedCostPkr: estimate ? estimate.videoCostPkr : null,
    estimate,
    quota: quotaInfo(resolved.providerName, b.durationSeconds),
    quotaWarning: (quotaInfo(resolved.providerName, b.durationSeconds) || {}).warning || null,
    generationsNeeded: generationsNeeded(b.durationSeconds),
    approvalRequired: false,
    approvalExpected: Boolean(!b.provider || b.provider === 'auto') && hybrid.paidCandidate() &&
      require('../providers').isConfigured('rapidapi-runway') && hybrid.usageThisMonth('rapidapi-runway') >= 5,
    message: resolved.providerName === 'local-animated'
      ? 'Job queued (FREE local engine: koi key/quota/card nahi, $0). Reference picture animated hogi, captions + music ke saath asal MP4 banega.'
      : resolved.providerName === 'rapidapi-runway'
        ? `Job queued (RapidAPI free plan: 5 generations/month; ye ${b.durationSeconds}s video ${generationsNeeded(b.durationSeconds)} generation(s) legi). ${quota && quota.exceedsMonthlyLimit ? 'WARNING: ye free monthly quota se zyada hai, generative clips poori nahi ban sakti — pehle 8s test karein. ' : ''}Quota khatam (HTTP 429) hua to paisay nahi kategay aur website khud free local engine se animated MP4 bana degi (generative AI nahi). Google Flow automatic fallback nahi hai, sirf manual prompts miltay hain.`
        : `Job queued with provider "${resolved.providerName}". Poll GET /api/jobs/${job.id} for progress.`,
  });
});

router.get('/jobs/:id', (req, res) => {
  const job = queue.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  const project = getProject(job.projectId);
  const approvalRow = hybrid.getApprovalByJob(job.id);
  res.json({
    job,
    approval: hybrid.publicApproval(approvalRow),
    approvalToken: job.status === 'awaiting_paid_approval' ? hybrid.takeApprovalToken(job.id) : null,
    project: project
      ? {
          id: project.id,
          title: project.title,
          status: project.status,
          demo: project.demo,
          upscaled4K: project.upscaled4K,
          error: project.error,
        }
      : null,
    demoMode: isDemoMode(),
  });
});

router.get('/jobs', (req, res) => {
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  res.json({ jobs: queue.listJobs(limit) });
});

router.post('/jobs/:id/approve-paid', (req, res) => {
  const job = queue.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  const r = hybrid.approvePaid(job.id, (req.body || {}).approvalToken);
  if (!r.ok) return res.status(r.code).json({ error: r.error, approval: hybrid.publicApproval(hybrid.getApprovalByJob(job.id)) });
  queue.updateJob(job.id, { status: 'queued', error: null, current_step: 'Paid ijazat mil gayi — sirf is ek video ke liye' });
  res.json({ ok: true, jobId: job.id, status: 'queued', approval: r.approval,
    message: 'Ijazat mil gayi. Sirf ye ek paid video banegi; agli paid video ke liye dobara ijazat chahiye hogi.' });
});
router.post('/jobs/:id/cancel-paid', (req, res) => {
  const job = queue.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  const r = hybrid.cancelPaid(job.id, (req.body || {}).approvalToken);
  queue.updateJob(job.id, { status: 'cancelled', current_step: 'Cancel — No Money Deducted' });
  res.json({ ok: true, jobId: job.id, status: 'cancelled', approval: r.approval, message: r.message });
});
router.post('/jobs/:id/use-free-local', (req, res) => {
  const job = queue.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  hybrid.cancelPaid(job.id, (req.body || {}).approvalToken);
  queue.updateJob(job.id, { status: 'queued', provider_used: 'local-animated', error: null,
    current_step: 'Free local engine se animated MP4 banegi ($0, generative AI nahi)' });
  res.json({ ok: true, jobId: job.id, status: 'queued',
    message: 'Free local engine chuna gaya: $0, animated reference-picture MP4 (generative AI nahi). Koi paid request nahi jayegi.' });
});

module.exports = router;
