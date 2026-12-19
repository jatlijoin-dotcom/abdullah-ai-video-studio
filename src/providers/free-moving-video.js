'use strict';
/** providers/free-moving-video.js — ASLI generative AI VIDEO, bilkul free.
 * Lightricks LTX-Video distilled model, official HF ZeroGPU Space
 * (Lightricks/ltx-video-distilled) text-to-video endpoint. Koi key,
 * card ya signup nahi; anonymous ZeroGPU quota shared hai is liye
 * kabhi kabhi "event: error / data: null" aata hai — provider khud
 * kai dafa retry karta hai, phir asal error deta hai. Paid kabhi nahi.
 * 19 Dec 2026 live test: 4s clips bani (boy jungle walking, lion
 * roaring + boy stepping back), asal body/camera motion ke saath.
 * Hadd: model chhota hai, quality Veo/Wan jaisi nahi; character lock
 * prompt description se hota hai, reference chehra exact nahi hota.
 * Clip ko 9:16 blurred-pad karke diya jata hai taake assembly crop
 * character na kaate. Motion validation jobs.js mein lazmi hai.
 */
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { VideoProvider, ProviderError, sleep, downloadToFile } = require('./base');
const { runFfmpeg } = require('../ffmpeg');

const SPACE = process.env.LTX_VIDEO_SPACE || 'https://lightricks-ltx-video-distilled.hf.space';

function motionPrompt(args) {
  const base = String(args.scenePrompt || args.storyPrompt || '').replace(/\s+/g, ' ').slice(0, 400);
  const style = args.mode === 'realistic'
    ? 'Photorealistic cinematic video, natural daylight. '
    : 'Bright 3D cartoon animated movie, wide shot, whole body and head fully visible. ';
  return `${style}${base}. Natural body movement, walking, expressive face, ` +
    'camera slowly moves, environment moves, smooth cinematic motion, ' +
    'same character, same face, same clothes in every shot.';
}

class FreeMovingVideoProvider extends VideoProvider {
  get name() { return 'free-moving-video'; }
  get capabilities() {
    return { supportsReferenceImage: false, maxClipSeconds: 8, supportsAudio: false, native4K: false, generativeVideo: true };
  }
  estimateCostSeconds() {
    return { amount: 0, currency: 'USD', note: 'LTX-Video free ZeroGPU Space: $0, koi key/card nahi. Anonymous quota shared hai; kabhi retry lagta hai, quota khatam ho to asal error aayega, paisay nahi kategay.' };
  }
  async checkStatus() { return { status: 'complete' }; }

  async generateOnce(prompt, duration) {
    const headers = { 'Content-Type': 'application/json' };
    if (process.env.HF_TOKEN) headers.Authorization = `Bearer ${process.env.HF_TOKEN}`;
    const call = await axios.post(`${SPACE}/gradio_api/call/text_to_video`, {
      data: [prompt,
        'worst quality, inconsistent motion, blurry, jittery, distorted, static, still image, text, watermark',
        null, null, 512, 704, 'text-to-video', duration, 9, 42, false, 1, false],
    }, { headers, timeout: 180000 });
    const eventId = call.data && call.data.event_id;
    if (!eventId) throw new ProviderError('PROVIDER_ERROR', 'LTX Space ne event_id nahi diya.');
    const res = await axios.get(`${SPACE}/gradio_api/call/text_to_video/${eventId}`,
      { headers, timeout: 300000, responseType: 'text', validateStatus: () => true });
    const text = String(res.data || '');
    const m = text.match(/event: complete\s*\ndata: (.+)/);
    if (!m) {
      const quota = /zerogpu|quota|exceeded|queue|event: error/i.test(text);
      throw new ProviderError(quota ? 'PROVIDER_QUOTA' : 'PROVIDER_ERROR',
        `LTX Space error${quota ? ' (ZeroGPU quota/queue — HF_TOKEN honay ke bawajood account quota/queue dastiyab nahi)' : ''}: ${text.slice(0, 200) || 'khaali jawab'}`);
    }
    const data = JSON.parse(m[1]);
    const first = Array.isArray(data) ? data[0] : data;
    const video = first && (first.video || first);
    const url = video && (video.url || (video.path ? `${SPACE}/gradio_api/file=${video.path}` : null));
    if (!url) throw new ProviderError('PROVIDER_ERROR', `LTX result mein video URL nahi: ${m[1].slice(0, 200)}`);
    return { url, eventId };
  }

  async generateClip(args) {
    if (!process.env.HF_TOKEN) {
      throw new ProviderError('PROVIDER_NOT_CONFIGURED',
        'free-moving-video (LTX): HF_TOKEN backend Environment Variables mein set nahi hai. ' +
        'Anonymous ZeroGPU quota par inhisaar khatam kar diya gaya hai (19 Dec 2026 live fail). ' +
        'Free Hugging Face account ka Read token Render env mein HF_TOKEN ke naam se lagayein; token chat/frontend mein kabhi na bhejein.');
    }
    const duration = Math.min(8, Math.max(2, Math.round(args.durationSec || 4)));
    const prompt = motionPrompt(args);
    let lastErr = null;
    // Quota/queue par bar bar retry quota aur waqt zaya karta hai: max 2.
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const { url, eventId } = await this.generateOnce(prompt, duration);
        await fs.promises.mkdir(args.outDir, { recursive: true });
        const raw = path.join(args.outDir, `scene-${(args.sceneIndex || 0) + 1}-ltx-raw.mp4`);
        await downloadToFile(url, raw);
        if (!fs.existsSync(raw) || fs.statSync(raw).size < 50000) {
          throw new ProviderError('PROVIDER_ERROR', 'LTX clip download khaali/chhoti hai.');
        }
        // 9:16 blurred-pad: pura manzar dikhe, assembly crop na kaate.
        const dest = path.join(args.outDir, `scene-${(args.sceneIndex || 0) + 1}-free-moving.mp4`);
        if (args.aspect === '16:9') {
          fs.copyFileSync(raw, dest);
        } else {
          await runFfmpeg(['-y', '-i', raw, '-filter_complex',
            '[0:v]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=20:5[bg];' +
            '[0:v]scale=720:-2[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,fps=30,format=yuv420p[v]',
            '-map', '[v]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', dest]);
        }
        return { clipPath: dest, providerJobId: eventId, durationSec: duration, status: 'complete', generativeVideo: true };
      } catch (e) {
        lastErr = e instanceof ProviderError ? e
          : new ProviderError('PROVIDER_ERROR', `LTX free video fail: ${String(e.message || e).slice(0, 220)}`);
        if (e.code === 'PROVIDER_QUOTA' || e.code === 'PROVIDER_NOT_CONFIGURED') throw e;
        if (attempt < 2) await sleep(5000);
      }
    }
    throw lastErr || new ProviderError('PROVIDER_ERROR', 'LTX free video nahi bani.');
  }
}
module.exports = { FreeMovingVideoProvider, motionPrompt };
