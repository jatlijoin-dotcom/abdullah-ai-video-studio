'use strict';
/**
 * providers/local-animated.js — FREE self-hosted video engine.
 *
 * Ye koi bahar ki AI API nahi hai: website ke apne server par FFmpeg se
 * reference picture ko animated moving clip mein badalta hai (slow zoom /
 * pan, blurred background fill, scene title, phir pipeline captions +
 * music + voice jodti hai). Is liye:
 *   - koi API key nahi, koi quota nahi, koi card nahi, paisay $0
 *   - owner apni website par jitni marzi videos bana sakta hai
 *     (sirf server ki compute limit hai)
 * Honest limit: ye generative AI video (Veo/Runway jaisi) NAHI hai —
 * chehra reference picture wala hi rehta hai (face change nahi hota),
 * lekin character khud chal-phir / bol nahi sakta. Asli AI clip chahiye
 * to provider key / Google Flow pack wala rasta alag se maujood hai.
 */
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { VideoProvider } = require('./base');
const { runFfmpeg, pickFont, splitCaption } = require('../ffmpeg');

const PALETTES = [
  ['0x0f2a43', '0x1b6ca8'],
  ['0x2b1055', '0x7597de'],
  ['0x3a1c00', '0xb7791f'],
  ['0x06281e', '0x1e8a5a'],
  ['0x2d0a31', '0x8e2a84'],
  ['0x101828', '0x475467'],
  ['0x3b0d0c', '0xb42318'],
  ['0x0b2e2f', '0x0e9384'],
];

function dims(aspect, quality) {
  const hi = quality === '1080p' || quality === '4K';
  if (aspect === '16:9') return hi ? [1920, 1080] : [1280, 720];
  return hi ? [1080, 1920] : [720, 1280];
}

class LocalAnimatedProvider extends VideoProvider {
  get name() { return 'local-animated'; }
  get capabilities() {
    return { supportsReferenceImage: true, maxClipSeconds: 30, supportsAudio: false, native4K: false };
  }
  estimateCostSeconds() {
    return { amount: 0, currency: 'USD', note: 'Local free engine: $0, no API key, no quota. Animated reference-picture video, not generative AI.' };
  }
  async checkStatus() { return { status: 'complete' }; }

  async generateClip(args) {
    const {
      referenceImagePath, aspect = '9:16', quality = '720p',
      durationSec = 8, outDir, sceneIndex = 0, sceneTitle = '', narration = '',
    } = args;
    await fs.promises.mkdir(outDir, { recursive: true });
    const [W, H] = dims(aspect, quality);
    const fps = 30;
    const frames = Math.max(1, Math.round(durationSec * fps));
    const dest = path.join(outDir, `local-animated-${randomUUID()}.mp4`);
    const font = pickFont();
    const title = (sceneTitle || `Scene ${sceneIndex + 1}`).replace(/\s+/g, ' ').trim();
    const titleFile = path.join(outDir, `title-${randomUUID()}.txt`);
    const lines = splitCaption(title, Math.max(16, Math.floor(W / 30))).slice(0, 2);
    fs.writeFileSync(titleFile, lines.join('\n'), 'utf8');

    // Motion variety per scene: zoom-in, zoom-out, pan-left, pan-right.
    const mode = sceneIndex % 4;
    const zExpr = mode === 1
      ? `max(1.10-0.0004*on,1.01)`
      : `min(1.01+0.0004*on,1.10)`;
    const xExpr = mode === 2 ? `(iw-iw/zoom)*on/${frames}` :
      mode === 3 ? `(iw-iw/zoom)*(1-on/${frames})` : `iw/2-(iw/zoom/2)`;
    const zoom = `zoompan=z='${zExpr}':x='${xExpr}':y='ih/2-(ih/zoom/2)':d=${frames}:s=${W}x${H}:fps=${fps}`;

    let titleFilter = '';
    if (font) {
      const fsPx = Math.max(30, Math.round(W * 0.062));
      titleFilter =
        `,drawbox=x=0:y=0:w=${W}:h=${Math.round(H * 0.16)}:color=black@0.55:t=fill` +
        `,drawtext=fontfile=${font}:textfile='${titleFile}':fontsize=${fsPx}:fontcolor=white:` +
        `x=(w-text_w)/2:y=${Math.round(H * 0.035)}:line_spacing=8`;
    }

    const hasRef = referenceImagePath && fs.existsSync(referenceImagePath);
    let ffArgs;
    if (hasRef) {
      // Blurred fill background + full reference picture in front (pura
      // show, face crop nahi), phir slow zoom/pan se motion.
      const filter =
        `[0:v]split=2[bg][fg];` +
        `[bg]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},` +
        `gblur=sigma=28,eq=brightness=-0.18:saturation=0.85[bgb];` +
        `[fg]scale=${W}:${H}:force_original_aspect_ratio=decrease[fgs];` +
        `[bgb][fgs]overlay=(W-w)/2:(H-h)/2,scale=${W * 2}:${H * 2},${zoom},` +
        `setsar=1,format=yuv420p${titleFilter}[v]`;
      ffArgs = ['-y', '-loop', '1', '-i', referenceImagePath,
        '-filter_complex', filter, '-map', '[v]',
        '-t', String(durationSec), '-r', String(fps),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
        '-pix_fmt', 'yuv420p', dest];
    } else {
      const [c0, c1] = PALETTES[sceneIndex % PALETTES.length];
      const filter =
        `[0:v]scale=${W * 2}:${H * 2},${zoom},setsar=1,format=yuv420p${titleFilter}[v]`;
      ffArgs = ['-y', '-f', 'lavfi',
        '-i', `gradients=s=${W}x${H}:c0=${c0}:c1=${c1}:speed=0.015:d=${durationSec}:r=${fps}`,
        '-filter_complex', filter, '-map', '[v]',
        '-t', String(durationSec), '-r', String(fps),
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20',
        '-pix_fmt', 'yuv420p', dest];
    }
    try {
      await runFfmpeg(ffArgs);
    } finally {
      fs.rmSync(titleFile, { force: true });
    }
    return { clipPath: dest, providerJobId: null, durationSec, status: 'complete' };
  }
}

module.exports = { LocalAnimatedProvider };
