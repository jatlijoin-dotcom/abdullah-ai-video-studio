'use strict';
/** providers/hf-zerogpu.js — ASLI generative AI VIDEO, free.
 * Hugging Face ZeroGPU Space par Wan 2.2 image-to-video (Apache-2.0):
 * start tasveer se character asal mein move karta hai (chalna, chehra,
 * camera) — slideshow/zoom-pan NAHI hai.
 * Free hadd: HF free account ko roz ~5 minute ZeroGPU time milta hai;
 * baghair token anonymous quota bohat kam/shared hai aur jaldi khatam
 * ho jata hai (19 Dec 2026 test: "You have exceeded your ZeroGPU runs
 * limit"). Is liye HF_TOKEN (free account, koi card nahi) Render env
 * mein lazmi hai. Token frontend mein kabhi nahi jata.
 * Space badalna ho to HF_VIDEO_SPACE env se host badlein; endpoint
 * /generate_video (input_image, prompt, steps, negative, duration,
 * guidance, guidance2, seed, randomize) wala Space chahiye.
 */
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { VideoProvider, ProviderError, sleep, downloadToFile } = require('./base');

const DEFAULT_SPACE = 'https://zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space';

class HfZeroGpuProvider extends VideoProvider {
  get name() { return 'hf-zerogpu'; }
  get capabilities() {
    return { supportsReferenceImage: true, maxClipSeconds: 5, supportsAudio: false, native4K: false, generativeVideo: true };
  }
  estimateCostSeconds() {
    return { amount: 0, currency: 'USD', note: 'Hugging Face ZeroGPU free quota (HF free account, roz ~5 min GPU time). $0, koi card nahi; quota khatam ho to asal error aayega.' };
  }
  space() { return (process.env.HF_VIDEO_SPACE || DEFAULT_SPACE).replace(/\/$/, ''); }
  headers() {
    const h = {};
    if (process.env.HF_TOKEN) h.Authorization = `Bearer ${process.env.HF_TOKEN}`;
    return h;
  }
  async checkStatus() { return { status: 'complete' }; }

  async startImage(args) {
    if (args.referenceImagePath && fs.existsSync(args.referenceImagePath)) return args.referenceImagePath;
    // Start frame: free AI image se scene ki tasveer, phir Wan usay move karega.
    const { FreeAiImageProvider } = require('./free-ai-image');
    const img = new FreeAiImageProvider();
    const { visualPrompt } = require('./free-ai-image');
    const prompt = visualPrompt ? visualPrompt(args.scenePrompt, args.mode, args.storyPrompt) : args.scenePrompt;
    return img.fetchSceneImage(prompt, args.aspect, args.outDir, 42 + (args.sceneIndex || 0));
  }

  async generateClip(args) {
    if (!process.env.HF_TOKEN) {
      throw new ProviderError('PROVIDER_NOT_CONFIGURED',
        'hf-zerogpu: HF_TOKEN set nahi hai. Hugging Face par free account bana kar token Render Environment Variables mein HF_TOKEN ke naam se lagayein (koi card nahi). Baghair token anonymous ZeroGPU quota khatam milta hai.');
    }
    const space = this.space();
    const imgPath = await this.startImage(args);
    // 1) Start image upload
    const form = new FormData();
    form.append('files', new Blob([fs.readFileSync(imgPath)]), path.basename(imgPath));
    let up;
    try {
      up = await axios.post(`${space}/gradio_api/upload`, form, { headers: this.headers(), timeout: 120000 });
    } catch (e) {
      throw new ProviderError('PROVIDER_ERROR', `HF Space upload fail: HTTP ${e.response ? e.response.status : ''} ${String(e.message).slice(0, 160)}`);
    }
    const uploaded = Array.isArray(up.data) ? up.data[0] : null;
    if (!uploaded) throw new ProviderError('PROVIDER_ERROR', 'HF Space ne image upload ka path nahi diya.');
    // 2) Queue call
    const duration = Math.min(5, Math.max(2, args.durationSec || 4));
    const motion = `${args.scenePrompt}. Natural body movement, walking, expressive face, camera slowly moves, environment moves, smooth cinematic motion, same character, same clothes.`;
    let call;
    try {
      call = await axios.post(`${space}/gradio_api/call/generate_video`, {
        data: [
          { path: uploaded, meta: { _type: 'gradio.FileData' } },
          motion, 6, args.negativePrompt || 'static, still image, blurry, deformed, text, watermark',
          duration, 1, 1, 42, false,
        ],
      }, { headers: { ...this.headers(), 'Content-Type': 'application/json' }, timeout: 120000 });
    } catch (e) {
      const body = e.response && e.response.data ? JSON.stringify(e.response.data).slice(0, 300) : '';
      throw new ProviderError('PROVIDER_ERROR', `HF ZeroGPU call fail: HTTP ${e.response ? e.response.status : ''} ${body || e.message}`);
    }
    const eventId = call.data && call.data.event_id;
    if (!eventId) throw new ProviderError('PROVIDER_ERROR', 'HF Space ne event_id nahi diya.');
    // 3) SSE result (ZeroGPU queue + generation, zyada se zyada ~8 min)
    const deadline = Date.now() + 8 * 60 * 1000;
    let lastErr = '';
    while (Date.now() < deadline) {
      try {
        const res = await axios.get(`${space}/gradio_api/call/generate_video/${eventId}`,
          { headers: this.headers(), timeout: 60000, responseType: 'text', validateStatus: () => true });
        const text = String(res.data || '');
        if (/ZeroGPU|quota|exceeded/i.test(text) && /error/i.test(text)) {
          throw new ProviderError('PROVIDER_QUOTA', `HF ZeroGPU quota/error (HF_TOKEN hai lekin account quota/queue dastiyab nahi): ${text.slice(0, 300)}`);
        }
        const m = text.match(/event: complete\s*\ndata: (.+)/);
        if (m) {
          const data = JSON.parse(m[1]);
          const first = Array.isArray(data) ? data[0] : data;
          const video = first && (first.video || first);
          const url = video && (video.url || (video.path ? `${space}/gradio_api/file=${video.path}` : null));
          if (!url) throw new ProviderError('PROVIDER_ERROR', `HF result mein video URL nahi: ${m[1].slice(0, 200)}`);
          await fs.promises.mkdir(args.outDir, { recursive: true });
          const dest = path.join(args.outDir, `scene-${(args.sceneIndex || 0) + 1}-hf-wan22.mp4`);
          await downloadToFile(url, dest, this.headers());
          return { clipPath: dest, providerJobId: eventId, durationSec: duration, status: 'complete' };
        }
        if (/event: error/.test(text)) {
          throw new ProviderError(/zerogpu|quota|exceeded/i.test(text) ? 'PROVIDER_QUOTA' : 'PROVIDER_ERROR', `HF Space error: ${text.slice(0, 300)}`);
        }
      } catch (e) {
        if (e instanceof ProviderError) throw e;
        lastErr = e.message;
      }
      await sleep(5000);
    }
    throw new ProviderError('PROVIDER_TIMEOUT', `HF ZeroGPU clip 8 minute mein nahi bani (queue/quota). Aakhri error: ${lastErr}`);
  }
}
module.exports = { HfZeroGpuProvider };
