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
const platform = require('../platform');
const { isConfigured, providerAvailability, isPictureProvider } = require('../providers');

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
      ![...hybrid.FREE_PROVIDERS, ...hybrid.PAID_PROVIDERS, 'free-ai-image', 'local-animated'].includes(b.provider)) {
    errors.push('provider must be auto, a free provider, or a paid provider (paid needs approval)');
  }
  return { errors, b };
}

router.post('/generate', (req, res) => {
  const { errors, b } = validateGenerateBody(req.body);
  if (b.provider && isPictureProvider(b.provider)) {
    return res.status(409).json({ error: 'Tasveer animated karne wala provider band hai. Ye asli moving AI video nahi hai, is liye job Completed kabhi nahi hoga. Auto ya asli generative provider chunein; quota khatam ho to job Failed hoga, picture fallback nahi chalega. Koi paisa nahi kata.' });
  }
  if (!errors.length && req.user) {
    try { platform.charge(req, Math.ceil(b.durationSeconds / 8), 'video generation ' + b.durationSeconds + 's'); }
    catch (e) { return res.status(e.status || 402).json({ error: e.message }); }
  }
  if (errors.length) return res.status(400).json({ error: errors.join('; ') });
  if (b.provider && hybrid.isFreeProvider(b.provider)) {
    const av = providerAvailability(b.provider);
    if (!av.available) {
      return res.status(409).json({ error: `Provider ${b.provider} available nahi hai: ${av.availabilityReason} ` +
        'Auto chunein to sirf configured/available free provider chalega; paid kabhi automatic nahi chalega.' });
    }
  }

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
    const estProvider = resolved.providerName;
    estimate = estProvider ? estimateCost({
      provider: estProvider,
      quality: b.quality,
      durationSeconds: b.durationSeconds,
      hasReferenceImage: Boolean(b.characterId),
    }) : null;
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
    providerReason: resolved.unavailable ? resolved.reason : null,
    message: resolved.unavailable
      ? 'Job queued hai lekin koi asli generative provider available nahi: ' + resolved.reason + ' Job wazeh error ke saath Failed hoga, slideshow success nahi dikhega. Paid automatic nahi chalega.'
      : resolved.providerName === 'rapidapi-runway'
        ? `Job queued (RapidAPI free plan: 5 generations/month; ye ${b.durationSeconds}s video ${generationsNeeded(b.durationSeconds)} generation(s) legi). ${quota && quota.exceedsMonthlyLimit ? 'WARNING: ye free monthly quota se zyada hai, generative clips poori nahi ban sakti — pehle 8s test karein. ' : ''}Quota khatam (HTTP 429) hua to paisay nahi kategay; doosra asli generative provider na ho to job wazeh quota error ke saath Failed hoga — tasveer animated karke success kabhi nahi hogi. Google Flow automatic fallback nahi hai, sirf manual prompts miltay hain.`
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
  // BAND: tasveer animated kabhi Completed nahi. Purana button bhi fail karega.
  return res.status(410).json({ error: 'Free local / AI visual picture provider band hai. Tasveer animated asli moving AI video nahi hai, is liye ye job is se Completed nahi hoga. Quota khatam ho to job Failed hoga; asli generative provider par Retry karein. Koi paisa nahi kata.' });
});

router.post('/jobs/:id/retry', (req, res) => {
  const job = queue.getJob(req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found' });
  if (!['failed', 'cancelled'].includes(job.status)) {
    return res.status(409).json({ error: `Sirf Failed job retry ho sakta hai (maujooda status: ${job.publicStatus}).` });
  }
  const provider = (req.body || {}).provider;
  if (provider && isPictureProvider(provider)) {
    return res.status(409).json({ error: 'Tasveer animated provider band hai — Retry bhi sirf asli generative provider/Auto se hoga. Picture video Completed kabhi nahi hoga.' });
  }
  if (provider && provider !== 'auto') {
    if (!hybrid.isFreeProvider(provider)) return res.status(400).json({ error: 'Retry sirf free provider ya Auto se hoga; paid ke liye nayi ijazat lazmi hai.' });
    const av = providerAvailability(provider);
    if (!av.available) return res.status(409).json({ error: `Provider ${provider} available nahi: ${av.availabilityReason}` });
  }
  queue.updateJob(job.id, { status: 'queued', progress: 0, error: null, retries: 0,
    provider_used: provider && provider !== 'auto' ? provider : null,
    current_step: 'queued (manual retry)' });
  res.json({ ok: true, jobId: job.id, status: 'queued', publicStatus: 'queued',
    message: 'Job dobara queue mein hai. Sirf asli generative free provider chalega; quota khatam ho to Failed, picture fallback nahi. Paid automatic nahi.' });
});

module.exports = router;
