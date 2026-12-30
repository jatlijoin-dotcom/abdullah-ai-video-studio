'use strict';
/**
 * server.js — Abdullah AI Video Studio backend.
 *
 * Express API + static frontend + background job worker.
 * Run:  npm install && cp .env.example .env && npm start
 * Env:  see .env.example (keys live ONLY in .env, never in code).
 */
require('dotenv').config();

const path = require('path');
const express = require('express');
const cors = require('cors');
const { spawn } = require('node:child_process');

const { initDb, closeDb } = require('./src/db');
const { detectConfiguredProvider } = require('./src/providers');
const { startWorker, isDemoMode, resolveProvider } = require('./src/jobs');
const generateRoutes = require('./src/routes/generate');
const projectRoutes = require('./src/routes/projects');
const characterRoutes = require('./src/routes/characters');
const settingsRoutes = require('./src/routes/settings');
const estimateRoutes = require('./src/routes/estimate');
const dashboardRoutes = require('./src/routes/dashboard');
const platformRoutes = require('./src/routes/platform');
const toolsRoutes = require('./src/routes/tools');
const heyLoverRoutes = require('./src/routes/hey-lover');
const shaheenRoutes = require('./src/routes/shaheen');
const { attachUser, migratePlatform } = require('./src/platform');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const VERSION = require('./package.json').version;

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));
app.use((req,res,next)=>{res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','SAMEORIGIN');res.setHeader('Referrer-Policy','same-origin');next();});
// Simple per-IP rate limit for API writes (abuse prevention, free tier).
const hits=new Map();
app.use('/api',(req,res,next)=>{if(req.method==='GET')return next();const k=req.ip;const now=Date.now();const arr=(hits.get(k)||[]).filter(t=>now-t<60000);arr.push(now);hits.set(k,arr);if(arr.length>60)return res.status(429).json({error:'Bohat zyada requests — aik minute ruk kar try karein.'});next();});
app.use(attachUser);

// Static frontend — the website in ./frontend/ (index.html, app.js,
// styles.css) is served at /. Registered before the API routes, but it
// only answers for files that actually exist in ./frontend/, so no /api/*
// route is shadowed (verified by the API tests).
app.use(express.static(path.join(__dirname, 'frontend')));

let ffmpegAvailable = false;
function checkFfmpeg() {
  return new Promise((resolve) => {
    const bin = process.env.FFMPEG_PATH || 'ffmpeg';
    const child = spawn(bin, ['-version']);
    child.on('error', () => resolve(false));
    child.on('close', (code) => resolve(code === 0));
  });
}

app.get('/api/health', (req, res) => {
  const resolved = resolveProvider();
  res.json({
    status: 'ok',
    app: 'abdullah-ai-video-studio',
    version: VERSION,
    demoMode: isDemoMode(),
    configuredProvider: resolved.providerName,
    generativeProviderAvailable: Boolean(resolved.providerName),
    providerReason: resolved.unavailable ? resolved.reason : null,
    availableProviders: require('./src/providers').availableProviders().filter((n) => ['rapidapi-runway','hf-zerogpu','free-moving-video'].includes(n)),
    availableFreeProviders: require('./src/providers').availableProviders().filter((n) => ['rapidapi-runway','hf-zerogpu','free-moving-video'].includes(n)),
    paidConfiguredProviders: require('./src/providers').availableProviders().filter((n) => ['omni','veo-ga','runway','kling','luma'].includes(n)),
    quotaNote: 'Free quota mehdood hai, unlimited nahi: RapidAPI 5 generations/month, HF ZeroGPU rozana account quota. Quota khatam ho to job Failed hoga, tasveer animated success kabhi nahi. Paid sirf qeemat dikha kar owner approval se.',
    referenceNote: 'Reference picture di ho to sirf tasveer istemal karne wala provider chalega; tasveer ignore karke video nahi banegi.',
    hybridSystem: 'free-first; paid sirf owner approval se',
    ffmpegAvailable,
    uptimeSeconds: Math.round(process.uptime()),
    time: new Date().toISOString(),
  });
});

app.use('/api', generateRoutes);
app.use('/api/projects', projectRoutes);
app.use('/api/characters', characterRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/estimate', estimateRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api', platformRoutes);
app.use('/api/tools', toolsRoutes);
app.use('/api', heyLoverRoutes);
app.use('/api', shaheenRoutes);

// SPA fallback: any non-API route serves the frontend index (if present).
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  const index = path.join(__dirname, 'frontend', 'index.html');
  res.sendFile(index, (err) => {
    if (err) {
      res.status(404).json({
        error: 'Frontend not installed in ./frontend/. The API is running — see /api/health.',
      });
    }
  });
});

// 404 for unknown API routes.
app.use('/api', (req, res) => {
  res.status(404).json({ error: `Unknown API route: ${req.method} ${req.path}` });
});

// Central error handler — always JSON, never a stack leak to the client.
app.use((err, req, res, _next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({
      error: `Upload too large (max ${process.env.MAX_UPLOAD_MB || 20} MB).`,
    });
  }
  if (err && err.message && /Only PNG, JPG or WebP/.test(err.message)) {
    return res.status(400).json({ error: err.message });
  }
  console.error('[error]', err && err.stack ? err.stack : err);
  res.status(500).json({ error: 'Internal server error. Check the server logs.' });
});

async function main() {
  initDb();
  migratePlatform();
  ffmpegAvailable = await checkFfmpeg();
  if (!ffmpegAvailable) {
    console.warn(
      '[warn] ffmpeg was NOT found on PATH. Video assembly will fail until ffmpeg is installed. ' +
        'Demo Mode (storyboard plans) still works.'
    );
  }
  if (isDemoMode()) {
    console.log('[info] Demo Mode is ON (DEMO_MODE=true or no provider key). Jobs will return storyboard plans, never fake videos.');
  } else {
    console.log(`[info] Hybrid free-first provider: ${resolveProvider().providerName} (paid kabhi automatic nahi)`);
  }

  const server = app.listen(PORT, HOST, () => {
    console.log(`[info] Abdullah AI Video Studio backend listening on http://${HOST}:${PORT}`);
    console.log(`[info] Website: http://${HOST}:${PORT}/`);
    console.log(`[info] Health: http://${HOST}:${PORT}/api/health`);
  });

  let worker = null;
  if (String(process.env.WORKER_ENABLED || 'true').toLowerCase() !== 'false') {
    worker = startWorker({ pollMs: Number(process.env.WORKER_POLL_MS || 5000) });
  }

  function shutdown(signal) {
    console.log(`[info] ${signal} received — shutting down gracefully…`);
    if (worker) worker.stop();
    server.close(() => {
      closeDb();
      console.log('[info] Shutdown complete.');
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  }
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('[fatal] Failed to start:', err);
  process.exit(1);
});
