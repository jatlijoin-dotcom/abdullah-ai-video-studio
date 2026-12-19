'use strict';
/**
 * visual-validation.js — export se pehle har scene clip ki asal visual
 * jaanch. Maqsad: neela gradient + "Scene 1" + captions wali file kabhi
 * "successful AI generation" na bane (18 Dec 2026 ki shikayat).
 *
 * Tareeqa: clip se 3 frames (25% / 50% / 75%) nikaal kar chhoti raw RGB
 * mein parho aur naapo:
 *   - rangon ki tadaad (quantized unique colours)
 *   - roshni ka phailao (luminance std-dev)
 *   - tafseel / kinare (padosi pixels ka farq = edge energy)
 *   - ek rang ka ghalba (sab se aam rang ka hissa, masalan neela)
 *   - frames ke darmiyan harkat (mean absolute difference)
 * Gradient/caption-only clip mein rang kam, tafseel taqreeban sifar aur
 * ek rang ka ghalba zyada hota hai — woh FAIL hota hai, wajah ke saath.
 * Asli AI visual (character, manzar, cheezein) mein ye sab zyada hota hai.
 */
const { spawn } = require('node:child_process');
const fs = require('fs');
const { probe } = require('./ffmpeg');

const W = 72;
const H = 128;

function frameRaw(file, atSec) {
  return new Promise((resolve, reject) => {
    const args = ['-v', 'error', '-ss', String(Math.max(0, atSec)), '-i', file,
      '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'];
    const child = spawn(process.env.FFMPEG_PATH || 'ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [];
    let err = '';
    child.stdout.on('data', (d) => chunks.push(d));
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      const buf = Buffer.concat(chunks);
      if (code !== 0 || buf.length < W * H * 3) {
        return reject(new Error(`frame nahi nikla (${atSec}s): ${err.trim().slice(-200)}`));
      }
      resolve(buf.subarray(0, W * H * 3));
    });
  });
}

function analyseFrame(buf) {
  const n = W * H;
  const colours = new Map();
  let lumSum = 0;
  let lumSq = 0;
  let blueDom = 0;
  for (let i = 0; i < n; i++) {
    const r = buf[i * 3]; const g = buf[i * 3 + 1]; const b = buf[i * 3 + 2];
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    colours.set(key, (colours.get(key) || 0) + 1);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    lumSum += lum; lumSq += lum * lum;
    if (b > r + 25 && b > g + 10) blueDom++;
  }
  const mean = lumSum / n;
  const std = Math.sqrt(Math.max(0, lumSq / n - mean * mean));
  // Edge energy: right + down neighbour farq.
  let edge = 0; let edgeN = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      if (x + 1 < W) { edge += Math.abs(buf[i] - buf[i + 3]) + Math.abs(buf[i + 1] - buf[i + 4]) + Math.abs(buf[i + 2] - buf[i + 5]); edgeN++; }
      if (y + 1 < H) { const j = i + W * 3; edge += Math.abs(buf[i] - buf[j]) + Math.abs(buf[i + 1] - buf[j + 1]) + Math.abs(buf[i + 2] - buf[j + 2]); edgeN++; }
    }
  }
  const topColourShare = Math.max(...colours.values()) / n;
  return {
    uniqueColours: colours.size,
    luminanceStd: +std.toFixed(1),
    edgeEnergy: +(edge / Math.max(1, edgeN)).toFixed(2),
    topColourShare: +topColourShare.toFixed(3),
    blueShare: +(blueDom / n).toFixed(3),
  };
}

function frameDiff(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
  return +(s / a.length).toFixed(2);
}

/**
 * Ek clip validate karo. Returns { ok, reasons[], metrics }.
 * FAIL matlab: asal manzar nahi hai (gradient / khaali / caption-only).
 */
async function validateClipVisuals(file, opts = {}) {
  const info = await probe(file).catch((e) => { throw new Error(`Visual validation: clip parhi nahi gayi — ${e.message}`); });
  const reasons = [];
  if (!info.hasVideo || !info.width || !info.height) reasons.push('clip mein video stream hi nahi hai');
  if (!info.duration || info.duration < 1) reasons.push(`clip ki duration bohat kam hai (${info.duration || 0}s)`);
  if (reasons.length) return { ok: false, reasons, metrics: { info } };

  const times = [0.25, 0.5, 0.75].map((f) => +(info.duration * f).toFixed(2));
  const frames = [];
  for (const t of times) frames.push(await frameRaw(file, t));
  const perFrame = frames.map(analyseFrame);
  const avg = (k) => +(perFrame.reduce((a, f) => a + f[k], 0) / perFrame.length).toFixed(2);
  const metrics = {
    width: info.width, height: info.height, duration: info.duration,
    uniqueColours: avg('uniqueColours'),
    luminanceStd: avg('luminanceStd'),
    edgeEnergy: avg('edgeEnergy'),
    topColourShare: avg('topColourShare'),
    blueShare: avg('blueShare'),
    motion: frameDiff(frames[0], frames[2]),
    perFrame,
  };
  // Haddain asal clips par naap kar rakhi hain: gradient+caption clip
  // edgeEnergy ~1-3, uniqueColours < 120, topColourShare > 0.45 deta hai;
  // asli manzar edgeEnergy > 8, uniqueColours > 250, topColourShare < 0.35.
  if (metrics.edgeEnergy < 5) reasons.push(`manzar mein tafseel nahi (edgeEnergy ${metrics.edgeEnergy} < 5) — gradient/khaali background lagta hai`);
  if (metrics.uniqueColours < 160) reasons.push(`rang bohat kam hain (uniqueColours ${metrics.uniqueColours} < 160) — asal scene nahi lagta`);
  if (metrics.topColourShare > 0.42) reasons.push(`ek hi rang ka ghalba hai (${Math.round(metrics.topColourShare * 100)}% frame) — khaali background lagta hai`);
  if (metrics.luminanceStd < 18) reasons.push(`roshni ka phailao bohat kam hai (std ${metrics.luminanceStd} < 18)`);
  if (opts.requireMotion && metrics.motion < 0.4) reasons.push(`frames mein harkat nahi (motion ${metrics.motion}) — still picture hai`);
  return { ok: reasons.length === 0, reasons, metrics };
}

module.exports = { validateClipVisuals, analyseFrame };

/** Final MP4 verification: file, size, video stream, duration, aspect,
 *  aur (generative provider ho to) asal motion. Pass ke baghair job
 *  kabhi Completed nahi hota. */
async function verifyMp4(file, opts = {}) {
  const reasons = [];
  if (!file || !fs.existsSync(file)) return { ok: false, reasons: ['MP4 file maujood hi nahi hai'], metrics: {} };
  const size = fs.statSync(file).size;
  if (size < 50000) reasons.push(`MP4 bohat chhoti hai (${size} bytes)`);
  let visual;
  try { visual = await validateClipVisuals(file, { requireMotion: Boolean(opts.requireMotion) }); }
  catch (e) { return { ok: false, reasons: [`MP4 parhi nahi gayi: ${e.message}`], metrics: { size } }; }
  reasons.push(...visual.reasons);
  const m = visual.metrics || {};
  if (opts.expectedDurationSec && m.duration < Math.max(2, opts.expectedDurationSec * 0.6)) {
    reasons.push(`MP4 duration ${m.duration}s umeed ${opts.expectedDurationSec}s se bohat kam hai`);
  }
  if (opts.aspect && m.width && m.height) {
    const ratio = m.width / m.height;
    const want = opts.aspect === '16:9' ? 16 / 9 : 9 / 16;
    if (Math.abs(ratio - want) > 0.08) reasons.push(`MP4 aspect ${m.width}x${m.height} matlooba ${opts.aspect} nahi hai`);
  }
  return { ok: reasons.length === 0, reasons, metrics: { ...m, size } };
}
module.exports.verifyMp4 = verifyMp4;
