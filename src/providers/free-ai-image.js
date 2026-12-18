'use strict';
/**
 * providers/free-ai-image.js — FREE asal AI visual har scene ke liye.
 *
 * Pollinations Classic API (image.pollinations.ai): koi key/signup/card
 * nahi, model "sana", rate limit 1 image / 45s per network IP, size area
 * 768x768 tak (aspect ratio barqarar). Har scene ka prompt bhej kar asal
 * AI-generated tasveer (character + manzar) li jati hai, phir usi tasveer
 * ko slow zoom/pan se animated clip banaya jata hai.
 *
 * HONEST LIMIT: ye AI-generated VISUAL hai, generative AI VIDEO nahi —
 * character khud chal/bol nahi sakta. Generative motion ke liye
 * rapidapi-runway (free quota) ya paid provider (ijazat se) hai.
 * Lekin neelay gradient + "Scene 1" caption wali file kabhi nahi banti:
 * image na mile to asal HTTP error ke saath job FAIL hota hai.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const axios = require('axios');
const { VideoProvider, ProviderError, sleep } = require('./base');
const { LocalAnimatedProvider } = require('./local-animated');
const { validateClipVisuals } = require('../visual-validation');

const BASE = 'https://image.pollinations.ai/prompt/';

const URDU_WORDS = [
  [/\bbilli\b/gi, 'tiny kitten'], [/\bkutta\b/gi, 'dog'], [/\bkabootar\b/gi, 'pigeon'],
  [/\btota\b/gi, 'parrot'], [/\bmaa\b/gi, 'mother'], [/\b(abbu|baap|walid)\b/gi, 'father'],
  [/\bbuzurg\b/gi, 'kind old man'], [/\bbacha\b/gi, 'child'], [/\bladka\b/gi, 'boy'],
  [/\bladki\b/gi, 'girl'], [/\bgaon\b/gi, 'village'], [/\bmasjid\b/gi, 'mosque'],
  [/\bkaaba\b/gi, 'the Kaaba in Makkah'], [/\bdua\b/gi, 'praying with raised hands'],
  [/\bbachata hai\b/gi, 'rescuing'], [/\bbachaya\b/gi, 'rescued'], [/\bdost\b/gi, 'friend'],
  [/\bkhana\b/gi, 'food'], [/\bpaani\b/gi, 'water'], [/\bbarish\b/gi, 'rain'],
  [/\bmeherbani\b/gi, 'kindness'], [/\bmohabbat\b/gi, 'love'], [/\bghareeb\b/gi, 'poor'],
  [/\bameer\b/gi, 'rich'], [/\broti\b/gi, 'bread'], [/\bmoral:.*$/gi, ''],
];
function visualPrompt(scenePrompt, mode, storyPrompt) {
  const style = mode === 'realistic'
    ? 'Photorealistic cinematic film still, bright natural daylight, detailed environment, vibrant colours'
    : 'Bright cheerful 3D Pixar-style cartoon film still, sunny daylight, vibrant colours, expressive characters, detailed background';
  let story = String(storyPrompt || '').trim();
  for (const [re, en] of URDU_WORDS) story = story.replace(re, en);
  story = story.replace(/\s+/g, ' ').slice(0, 260);
  const hero = /abdullah/i.test(storyPrompt || '')
    ? 'Main character Abdullah: kind young man, trimmed beard, black hoodie, gentle smile. '
    : '';
  const scene = story
    ? `Story scene: ${story}. `
    : `Scene: ${String(scenePrompt || '').replace(/\s+/g, ' ').slice(0, 260)}. `;
  return `${style}. ${hero}${scene}` +
    'Single full scene only, one panel, characters clearly visible with the background, ' +
    'no split screen, no collage, no text, no words, no logo.';
}

class FreeAiImageProvider extends VideoProvider {
  get name() { return 'free-ai-image'; }
  get capabilities() {
    return { supportsReferenceImage: false, maxClipSeconds: 30, supportsAudio: false, native4K: false, aiVisual: true, generativeVideo: false };
  }
  estimateCostSeconds() {
    return { amount: 0, currency: 'USD', note: 'Pollinations Classic free AI image: $0, no key, rate limit 1 image/45s per network. AI-generated scene visual animated; not generative AI video motion.' };
  }
  async checkStatus() { return { status: 'complete' }; }

  async fetchSceneImage(prompt, aspect, outDir, seed) {
    const vertical = aspect !== '16:9';
    const width = vertical ? 576 : 1024;
    const height = vertical ? 1024 : 576;
    const url = BASE + encodeURIComponent(prompt) +
      `?width=${width}&height=${height}&seed=${seed}&safe=true`;
    const hash = crypto.createHash('sha256').update(url).digest('hex').slice(0, 16);
    const cacheDir = path.join(outDir, 'ai-visuals');
    await fs.promises.mkdir(cacheDir, { recursive: true });
    const dest = path.join(cacheDir, `scene-${hash}.jpg`);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 20000) return dest;

    const headers = {};
    if (process.env.POLLINATIONS_API_KEY) headers.Authorization = `Bearer ${process.env.POLLINATIONS_API_KEY}`;
    let lastErr = null;
    for (let attempt = 1; attempt <= 4; attempt++) {
      try {
        const res = await axios.get(url, {
          responseType: 'arraybuffer', timeout: 120000, headers,
          validateStatus: () => true,
        });
        const type = String(res.headers['content-type'] || '');
        if (res.status === 200 && type.startsWith('image/') && res.data.byteLength > 20000) {
          fs.writeFileSync(dest, Buffer.from(res.data));
          return dest;
        }
        let body = '';
        try { body = Buffer.from(res.data).toString('utf8').slice(0, 400); } catch (_) {}
        lastErr = new ProviderError('PROVIDER_ERROR',
          `Free AI visual API (Pollinations) HTTP ${res.status}: ${body || type || 'khaali jawab'}`);
        // Rate limit: Retry-After / message ka waqt parho, utna ruko.
        if ((res.status === 429 || res.status === 402) && attempt < 4) {
          const m = /retry after (\d+)s/i.exec(body);
          const wait = Math.min(60, Math.max(10, Number(res.headers['retry-after']) || (m ? Number(m[1]) : 45)));
          await sleep((wait + 2) * 1000);
          continue;
        }
        throw lastErr;
      } catch (err) {
        if (err instanceof ProviderError) throw err;
        lastErr = new ProviderError('PROVIDER_ERROR', `Free AI visual API (Pollinations) request fail: ${err.message}`);
        if (attempt < 4) { await sleep(5000 * attempt); continue; }
        throw lastErr;
      }
    }
    throw lastErr || new ProviderError('PROVIDER_ERROR', 'Free AI visual API: image nahi mili.');
  }

  async generateClip(args) {
    const { scenePrompt, storyPrompt, aspect = '9:16', quality = '720p', durationSec = 8,
      outDir, sceneIndex = 0, mode } = args;
    const prompt = visualPrompt(scenePrompt, mode, storyPrompt);
    const animator = new LocalAnimatedProvider();
    let lastVisual = null;
    // Kharab/dhundli AI tasveer par naye seed se dobara — validation pass
    // honay tak, warna asal wajah ke saath fail. Gradient kabhi nahi.
    for (let attempt = 0; attempt < 3; attempt++) {
      const seed = 19122026 + sceneIndex * 7 + attempt * 1013;
      const imagePath = await this.fetchSceneImage(prompt, aspect, outDir, seed);
      const result = await animator.generateClip({
        referenceImagePath: imagePath, aspect, quality, durationSec,
        outDir, sceneIndex, sceneTitle: '', // "Scene 1" wala text NAHI
      });
      const visual = await validateClipVisuals(result.clipPath);
      if (visual.ok) {
        return { ...result, aiVisualImagePath: imagePath, visualPrompt: prompt, visualMetrics: visual.metrics };
      }
      lastVisual = visual;
    }
    throw new ProviderError('VISUAL_VALIDATION_FAILED',
      `Free AI visual 3 koshishon ke baad bhi validation pass nahi hua: ${lastVisual.reasons.join('; ')}. ` +
      'Gradient/caption-only video nahi banayi gayi.');
  }
}

module.exports = { FreeAiImageProvider, visualPrompt };
