'use strict';
/** routes/tools.js — Story, Image, Thumbnail, Voice, Editor, Assets.
 * Sab asal kaam hai: story storyboard engine se, image Pollinations free
 * AI se, thumbnail FFmpeg text overlay se, voice Piper local se (ho to),
 * editor FFmpeg trim/aspect/text export se. Fake kuch nahi. */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const axios = require('axios');
const { spawn } = require('node:child_process');
const { initDb, nowIso } = require('../db');
const P = require('../platform');
const { buildStoryboard } = require('../storyboard');
const { runFfmpeg, pickFont } = require('../ffmpeg');
const router = express.Router();

const storageDir = path.join(__dirname, '..', '..', 'storage', 'assets');
fs.mkdirSync(storageDir, { recursive: true });
const upload = multer({ dest: storageDir, limits: { fileSize: (Number(process.env.MAX_UPLOAD_MB) || 50) * 1024 * 1024 } });

function saveAsset(req, kind, title, filePath, mime) {
  const id = crypto.randomUUID();
  initDb().prepare('INSERT INTO assets VALUES (?,?,?,?,?,?,?)')
    .run(id, req.user ? req.user.id : null, kind, String(title || '').slice(0, 120), filePath, mime, nowIso());
  return { id, kind, title, downloadUrl: `/api/tools/assets/${id}/download` };
}
const escText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/%/g, '\\%').slice(0, 80);

/* Story Generator — scene-by-scene script + prompts (edit karke approve karein) */
router.post('/story', (req, res) => {
  const b = req.body || {};
  if (!b.prompt || String(b.prompt).trim().length < 3) return res.status(400).json({ error: 'Kahani ka prompt likhein.' });
  const duration = [8, 30, 60].includes(b.durationSeconds) ? b.durationSeconds : 60;
  const sb = buildStoryboard({
    prompt: String(b.prompt).slice(0, 500), mode: b.mode === 'realistic' ? 'realistic' : 'cartoon',
    durationSeconds: duration, aspect: b.aspect === '16:9' ? '16:9' : '9:16',
    quality: '720p', language: ['ur', 'hi', 'en'].includes(b.language) ? b.language : 'ur',
    character: b.characterName ? { name: b.characterName, description: b.characterDescription || '' } : null,
  });
  res.json({ story: sb, category: b.category || 'moral', note: 'Scenes edit karke Create tab mein yehi prompt use karein.' });
});

/* AI Image Generator — Pollinations free, asal AI tasveer */
async function fetchAiImage(prompt, aspect, style) {
  const vertical = aspect === '9:16'; const square = aspect === '1:1';
  const w = square ? 768 : vertical ? 576 : 1024, h = square ? 768 : vertical ? 1024 : 576;
  const styleText = style === 'realistic' ? 'photorealistic cinematic, natural light'
    : style === 'cartoon' ? 'bright 3D Pixar-style cartoon' : 'cinematic digital art';
  const url = 'https://image.pollinations.ai/prompt/' +
    encodeURIComponent(`${styleText}. ${prompt}. No text, no logo.`) +
    `?width=${w}&height=${h}&seed=${Math.floor(Math.random() * 1e6)}&safe=true`;
  const headers = {};
  if (process.env.POLLINATIONS_API_KEY) headers.Authorization = `Bearer ${process.env.POLLINATIONS_API_KEY}`;
  const r = await axios.get(url, { responseType: 'arraybuffer', timeout: 120000, headers });
  if (!r.data || r.data.length < 10000) throw new Error('AI image provider ne tasveer nahi di (rate limit ho sakta hai, 45s baad try karein).');
  const file = path.join(storageDir, `img-${Date.now()}.jpg`);
  fs.writeFileSync(file, Buffer.from(r.data));
  return file;
}
router.post('/image', async (req, res) => {
  const b = req.body || {};
  if (!b.prompt || String(b.prompt).trim().length < 3) return res.status(400).json({ error: 'Image prompt likhein.' });
  try {
    P.charge(req, 1, 'image generation');
    const file = await fetchAiImage(String(b.prompt).slice(0, 400), b.aspect || '9:16', b.style || 'cartoon');
    res.json({ asset: saveAsset(req, 'image', b.prompt, file, 'image/jpeg') });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

/* Thumbnail Generator — AI tasveer + bara title text (FFmpeg) */
router.post('/thumbnail', async (req, res) => {
  const b = req.body || {};
  if (!b.prompt || !b.title) return res.status(400).json({ error: 'Prompt aur title dono likhein.' });
  try {
    P.charge(req, 1, 'thumbnail generation');
    const vertical = b.aspect !== '16:9';
    const img = await fetchAiImage(String(b.prompt).slice(0, 400), vertical ? '9:16' : '16:9', b.style || 'cartoon');
    const out = path.join(storageDir, `thumb-${Date.now()}.jpg`);
    const W = vertical ? 720 : 1280, H = vertical ? 1280 : 720;
    const font = pickFont ? pickFont() : null;
    const draw = `drawtext=${font ? `fontfile=${font}:` : ''}text='${escText(b.title)}':fontsize=${vertical ? 64 : 72}:fontcolor=yellow:borderw=4:bordercolor=black:x=(w-text_w)/2:y=h-text_h-60`;
    await runFfmpeg(['-y', '-i', img, '-vf', `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${draw}`, '-frames:v', '1', out]);
    res.json({ asset: saveAsset(req, 'thumbnail', b.title, out, 'image/jpeg') });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

/* Voice Studio — Piper local Urdu (Render image mein hai); na ho to saaf error */
router.post('/voice', async (req, res) => {
  const b = req.body || {};
  const text = String(b.text || '').trim().slice(0, 600);
  if (text.length < 2) return res.status(400).json({ error: 'Bolne wala text likhein.' });
  const bin = process.env.PIPER_BIN || 'piper';
  const model = process.env.PIPER_MODEL_UR || '/app/piper/ur_PK-fasih-medium.onnx';
  if (!fs.existsSync(model)) return res.status(503).json({ error: 'Urdu voice engine (Piper) is server par available nahi. Video generation mein voice phir bhi pipeline se lagti hai jahan model ho.' });
  try {
    P.charge(req, 1, 'voice generation');
    const out = path.join(storageDir, `voice-${Date.now()}.wav`);
    await new Promise((resolve, reject) => {
      const child = spawn(bin, ['--model', model, '--output_file', out]);
      let err = ''; child.stderr.on('data', (d) => { err += d; });
      child.on('error', reject);
      child.on('close', (code) => code === 0 ? resolve() : reject(new Error('Piper fail: ' + err.slice(-200))));
      child.stdin.end(text);
    });
    res.json({ asset: saveAsset(req, 'voice', text.slice(0, 60), out, 'audio/wav') });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

/* Video Editor — upload, trim, aspect, text overlay, MP4 export */
router.post('/editor', upload.single('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Video file upload karein.' });
  const b = req.body || {};
  const start = Math.max(0, Number(b.start) || 0);
  const duration = Math.min(600, Math.max(1, Number(b.duration) || 60));
  const aspect = ['9:16', '16:9', '1:1'].includes(b.aspect) ? b.aspect : '9:16';
  const [W, H] = aspect === '9:16' ? [720, 1280] : aspect === '16:9' ? [1280, 720] : [720, 720];
  try {
    P.charge(req, 1, 'editor export');
    const out = path.join(storageDir, `edit-${Date.now()}.mp4`);
    let vf = `scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}`;
    if (b.text) vf += `,drawtext=text='${escText(b.text)}':fontsize=44:fontcolor=white:borderw=3:bordercolor=black:x=(w-text_w)/2:y=h-90`;
    await runFfmpeg(['-y', '-ss', String(start), '-i', req.file.path, '-t', String(duration),
      '-vf', vf, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', out]);
    res.json({ asset: saveAsset(req, 'edited-video', req.file.originalname, out, 'video/mp4') });
  } catch (e) { res.status(e.status || 502).json({ error: 'Editor fail: ' + e.message }); }
  finally { fs.unlink(req.file.path, () => {}); }
});

router.get('/assets', (req, res) => {
  const rows = req.user
    ? initDb().prepare('SELECT id, kind, title, mime, created_at FROM assets WHERE user_id=? ORDER BY created_at DESC LIMIT 100').all(req.user.id)
    : initDb().prepare('SELECT id, kind, title, mime, created_at FROM assets WHERE user_id IS NULL ORDER BY created_at DESC LIMIT 100').all();
  res.json({ assets: rows.map((r) => ({ ...r, downloadUrl: `/api/tools/assets/${r.id}/download` })) });
});
router.get('/assets/:id/download', (req, res) => {
  const row = initDb().prepare('SELECT * FROM assets WHERE id=?').get(req.params.id);
  if (!row || !fs.existsSync(row.file_path)) return res.status(404).json({ error: 'File nahi mili (server restart par free storage saaf ho sakti hai).' });
  if (row.user_id && (!req.user || (req.user.id !== row.user_id && req.user.role !== 'admin')))
    return res.status(403).json({ error: 'Ye file aap ki nahi hai.' });
  res.download(row.file_path);
});
module.exports = router;
