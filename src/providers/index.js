'use strict';
/**
 * providers/index.js — provider registry, capability table and cost estimation.
 *
 * Current providers (verified 2026-11-22):
 * - omni:   Gemini Omni Flash (gemini-omni-1.2-flash) via the Gemini API (paid,
 *            sirf tab jab GOOGLE_GEMINI_API_KEY set ho — default kabhi
 *            ghair-configured provider nahi hota, dekhein resolveEffectiveProvider).
 *            Veo 3.1 Preview models are DEAD (shut down Oct 22, 2026) and are not
 *            referenced anywhere in this codebase.
 * - veo-ga: Google Veo 3.1 GA (veo-3.1-generate-001) on Google Cloud / Vertex AI —
 *            needs a Cloud project, billing, a service account and a GCS bucket.
 * - runway: Runway Gen-4.5 (text + image) / Gen-4 Turbo (image only).
 * - kling:  Kling 4.0 (new official API, api-singapore.klingai.com).
 * - luma:   Luma Dream Machine Ray 2 (ray-3.2 is a separate Agents API, not used).
 *
 * Costs: every rate in CAPABILITIES.ratePerSecond is taken from the provider's
 * official pricing page linked in the same entry. A provider with ratePerSecond
 * null has no verified per-second USD rate — estimates return amount null and
 * say so, never an invented number.
 */
const { OmniProvider, RATE_PER_SECOND: OMNI_RATES } = require('./omni');
const { VeoGaProvider } = require('./veo-ga');
const { RunwayProvider } = require('./runway');
const { KlingProvider } = require('./kling');
const { LumaProvider } = require('./luma');
const { RapidApiRunwayProvider } = require('./rapidapi-runway');
const { LocalAnimatedProvider } = require('./local-animated');
const { FreeAiImageProvider } = require('./free-ai-image');
const { HfZeroGpuProvider } = require('./hf-zerogpu');
const { FreeMovingVideoProvider } = require('./free-moving-video');
const { ProviderError } = require('./base');

const CLASSES = {
  omni: OmniProvider,
  'veo-ga': VeoGaProvider,
  runway: RunwayProvider,
  kling: KlingProvider,
  luma: LumaProvider,
  'rapidapi-runway': RapidApiRunwayProvider,
  'free-ai-image': FreeAiImageProvider,
  'hf-zerogpu': HfZeroGpuProvider,
  'free-moving-video': FreeMovingVideoProvider,
  'local-animated': LocalAnimatedProvider,
};

/** Approximate PKR/USD rate used in estimates — labelled approximate everywhere. */
const PKR_PER_USD = 280;

const CAPABILITIES = {
  omni: {
    name: 'omni',
    generativeVideo: true,
    label: 'Gemini Omni Flash (Gemini API)',
    model: 'gemini-omni-1.2-flash',
    maxClipSeconds: 15,
    supportsReferenceImage: true,
    referenceImageNote: 'Up to 6 reference images are sent with the prompt (base64).',
    supportsAudio: true,
    native4K: false,
    qualityNote:
      'Resolution is settable: 720p native; 1080p and 4K are upscaled by Google (see the Omni docs).',
    envKey: 'GOOGLE_GEMINI_API_KEY',
    signupUrl: 'https://aistudio.google.com/',
    pricingUrl: 'https://ai.google.dev/gemini-api/docs/pricing',
    docsUrl: 'https://ai.google.dev/gemini-api/docs/omni',
    costNote:
      'Paid tier only, no free tier. Output video $12.00/1M tokens: 720p $0.07/s, 1080p (upsampled) $0.104/s, 4K (upsampled) $0.209/s, 360p $0.023/s. Verify the current rate on the pricing page.',
    ratePerSecond: OMNI_RATES,
  },
  'veo-ga': {
    name: 'veo-ga',
    generativeVideo: true,
    label: 'Google Veo 3.1 GA (Google Cloud / Vertex AI)',
    model: 'veo-3.1-generate-001 (or veo-3.1-fast-generate-001)',
    maxClipSeconds: 8,
    supportsReferenceImage: true,
    referenceImageNote: 'Local image file is uploaded with the request.',
    supportsAudio: true,
    native4K: false,
    qualityNote:
      'Generates 720p / 1080p clips; 4K is an FFmpeg upscale afterwards (labelled as upscaled).',
    envKey: 'GOOGLE_CLOUD_PROJECT + GOOGLE_APPLICATION_CREDENTIALS + VEO_GA_GCS_BUCKET',
    signupUrl: 'https://console.cloud.google.com/',
    pricingUrl: 'https://cloud.google.com/vertex-ai/generative-ai/pricing',
    docsUrl:
      'https://cloud.google.com/vertex-ai/generative-ai/docs/video/generate-videos-from-an-image',
    costNote:
      'Billed by Google Cloud (Vertex AI). NOT live-tested from this code — needs a Cloud project, billing, Vertex AI API enabled, a service account and a GCS bucket. Verify the current rate on the pricing page.',
    ratePerSecond: null,
  },
  runway: {
    name: 'runway',
    generativeVideo: true,
    label: 'Runway Gen-4.5 / Gen-4 Turbo',
    model: 'gen4.5 (text + image) / gen4_turbo (image only)',
    maxClipSeconds: 10,
    supportsReferenceImage: true,
    referenceImageNote: 'Local image file is sent as a data URI.',
    supportsAudio: false,
    native4K: false,
    qualityNote:
      'Generates up to 720p; 1080p/4K are FFmpeg upscales (labelled as upscaled).',
    envKey: 'RUNWAY_API_KEY',
    signupUrl: 'https://dev.runwayml.com/',
    pricingUrl: 'https://docs.dev.runwayml.com/guides/pricing',
    docsUrl: 'https://docs.dev.runwayml.com/',
    costNote:
      'Credit-based, 1 credit = $0.01: gen4_turbo 5 credits/s ($0.05/s), gen4.5 12 credits/s ($0.12/s). With a character reference image the pipeline uses gen4_turbo; without one it uses gen4.5. Verify the current rate on the pricing page.',
    ratePerSecond: { gen4_turbo: 0.05, gen4_5: 0.12 },
  },
  kling: {
    name: 'kling',
    generativeVideo: true,
    label: 'Kling 4.0',
    model: 'kling-4.0 (kling-4.0-flash also available)',
    maxClipSeconds: 30,
    supportsReferenceImage: true,
    referenceImageNote:
      'Reference image must be a PUBLIC image URL — a local file is not accepted by Kling.',
    supportsAudio: true,
    native4K: false,
    qualityNote:
      'Generates 720p / 1080p; this adapter requests 1080p for the 4K choice and upscales with FFmpeg (labelled as upscaled).',
    envKey: 'KLING_API_KEY',
    signupUrl: 'https://kling.ai/dev',
    pricingUrl: 'https://www.klingai.com/pricing',
    docsUrl: 'https://kling.ai/dev',
    costNote:
      'Credit-based (Kling API resource packs). No verified per-second USD rate in this repo — verify on the pricing page. NOT live-tested from this code.',
    ratePerSecond: null,
  },
  luma: {
    name: 'luma',
    generativeVideo: true,
    label: 'Luma Dream Machine (Ray 2)',
    model: 'ray-2',
    maxClipSeconds: 9,
    supportsReferenceImage: true,
    referenceImageNote:
      'Reference image must be a PUBLIC image URL — a local file is not accepted by Luma.',
    supportsAudio: false,
    native4K: false,
    qualityNote:
      'Generates 720p / 1080p (resolution is settable); 4K is an FFmpeg upscale (labelled as upscaled). Ray 3.2 is a separate Luma Agents API and is not implemented here.',
    envKey: 'LUMA_API_KEY',
    signupUrl: 'https://lumalabs.ai/',
    pricingUrl: 'https://lumalabs.ai/pricing',
    docsUrl: 'https://developers.lumalabs.ai/',
    costNote:
      'Credit-based, pay-as-you-go. No verified per-second USD rate in this repo — verify on the pricing page.',
    ratePerSecond: null,
  },
  'rapidapi-runway': {
    name: 'rapidapi-runway',
    generativeVideo: true,
    label: 'RunwayML via RapidAPI (free Basic plan)',
    model: 'gen2 text / gen3 image (fortunehoppers listing)',
    maxClipSeconds: 10,
    supportsReferenceImage: true,
    referenceImageNote: 'Reference image is sent as a data URI.',
    supportsAudio: false,
    native4K: false,
    qualityNote: 'Third-party RapidAPI listing, not official Runway. Free Basic plan: 5 generations/month.',
    envKey: 'RAPIDAPI_KEY',
    signupUrl: 'https://rapidapi.com/fortunehoppers/api/runwayml',
    pricingUrl: 'https://rapidapi.com/fortunehoppers/api/runwayml/pricing',
    docsUrl: 'https://aivideoapi.readme.io',
    costNote: 'Basic free plan subscribed 18 Dec 2026: $0/mo, 5 video generations/month. Quota khatam ho to HTTP 429 aata hai; website wazeh quota message dikha kar doosray asli generative provider par jati hai, warna job Failed hota hai — tasveer animated karke success kabhi nahi — paisay nahi kategay (koi card nahi laga). 8s test = 1 generation, 30s = 4, 60s = 8 (yani ek 60s video free monthly quota se zyada maangti hai). Google Flow koi automatic fallback NAHI hai — sirf manual copy-paste prompts ka pack milta hai.',
    ratePerSecond: { '720p': 0, '1080p': 0, '4K': 0, '360p': 0 },
  },
  'hf-zerogpu': {
    name: 'hf-zerogpu',
    label: 'Hugging Face ZeroGPU — Wan 2.2 (ASLI generative video, free)',
    model: 'Wan 2.2 image-to-video on HF ZeroGPU Space',
    maxClipSeconds: 5,
    supportsReferenceImage: true,
    referenceImageNote: 'Start frame/reference tasveer se character asal mein move karta hai.',
    supportsAudio: false,
    native4K: false,
    qualityNote: 'ASLI generative AI video motion hai (chalna, chehra, camera), slideshow nahi. Clip ~4-5s, 480p-720p; 8s = 2 clips jor kar.',
    envKey: 'HF_TOKEN (free HF account, koi card nahi)',
    signupUrl: 'https://huggingface.co/settings/tokens',
    pricingUrl: null,
    docsUrl: 'https://huggingface.co/docs/hub/spaces-zerogpu',
    costNote: 'Free: HF free account ko roz ~5 minute ZeroGPU time. Baghair HF_TOKEN anonymous quota khatam milta hai (19 Dec 2026 test). Quota khatam ho to asal error, paisay nahi kategay.',
    ratePerSecond: { '720p': 0, '1080p': 0, '4K': 0, '360p': 0 },
    generativeVideo: true,
  },
  'free-moving-video': {
    name: 'free-moving-video',
    label: 'Free Moving AI Video — LTX-Video (asli motion, $0)',
    model: 'LTX-Video distilled, official Lightricks HF ZeroGPU Space',
    maxClipSeconds: 8,
    supportsReferenceImage: false,
    referenceImageNote: 'Character lock prompt description se hota hai; reference chehra exact nahi hota.',
    supportsAudio: false,
    native4K: false,
    qualityNote: 'ASLI generative motion hai (chalna, chehra, camera), slideshow nahi. Chhota free model hai, quality Veo/Wan se kam; 8s = 2 shots jor kar.',
    envKey: 'HF_TOKEN (lazmi — anonymous ZeroGPU quota par inhisaar khatam)',
    signupUrl: 'https://huggingface.co/spaces/Lightricks/ltx-video-distilled',
    pricingUrl: null,
    docsUrl: 'https://huggingface.co/spaces/Lightricks/ltx-video-distilled',
    costNote: 'Free HF account ka HF_TOKEN backend env mein lazmi hai (card nahi). Token ke baghair ye provider configured/available NAHI dikhega — anonymous shared quota 19 Dec 2026 ko live fail hui. Token ho tab bhi account ki ZeroGPU quota khatam ho sakti hai; tab asal quota error dikhega, paisay nahi kategay.',
    ratePerSecond: { '720p': 0, '1080p': 0, '4K': 0, '360p': 0 },
    generativeVideo: true,
  },
  'free-ai-image': {
    name: 'free-ai-image',
    label: 'Free AI Visual (Pollinations Classic, no key)',
    model: 'sana image model — har scene ki asal AI tasveer, animated zoom/pan',
    maxClipSeconds: 30,
    supportsReferenceImage: false,
    referenceImageNote: 'Scene prompt se nayi AI tasveer banti hai; reference chehra lock nahi hota.',
    supportsAudio: false,
    native4K: false,
    qualityNote: 'AI-generated VISUAL hai, generative AI VIDEO motion nahi — tasveer animated hoti hai. Neela gradient/caption-only kabhi nahi: image na mile to asal HTTP error ke saath job fail.',
    envKey: 'none (optional POLLINATIONS_API_KEY for higher limits)',
    signupUrl: 'https://enter.pollinations.ai/',
    pricingUrl: null,
    docsUrl: 'https://image.pollinations.ai/',
    costNote: 'Bilkul free, koi key/card nahi. Rate limit 1 image/45s per network IP — 60s video (8 scenes) mein waqt lag sakta hai. Quota/rate-limit par asal error dikhta hai, jhooti kamyabi nahi.',
    ratePerSecond: { '720p': 0, '1080p': 0, '4K': 0, '360p': 0 },
    aiVisual: true,
    generativeVideo: false,
  },
  'local-animated': {
    name: 'local-animated',
    generativeVideo: false,
    label: 'Local Free Engine (website ke andar, FFmpeg)',
    model: 'animated reference-picture video (zoom/pan + captions + music)',
    maxClipSeconds: 30,
    supportsReferenceImage: true,
    referenceImageNote: 'Reference picture pura show hota hai, face crop nahi; wahi chehra har scene mein.',
    supportsAudio: false,
    native4K: false,
    qualityNote: 'Generative AI nahi hai: tasveer animated hoti hai, character khud move/bol nahi sakta. Badlay mein $0, koi key/quota/card nahi.',
    envKey: 'none (hamesha available)',
    signupUrl: null,
    pricingUrl: null,
    docsUrl: null,
    costNote: 'Bilkul free, unlimited (sirf server compute). Reference tasveer ho tabhi chalta hai; tasveer ke baghair gradient video banana band hai — wazeh error aata hai.',
    ratePerSecond: { '720p': 0, '1080p': 0, '4K': 0, '360p': 0 },
  },
};

/* Provider health: sirf configured hona kaafi nahi. Quota/queue fail
 * honay par provider cooldown mein jata hai aur Auto chain usay dobara
 * nahi chunti jab tak cooldown khatam na ho. Token/key ki value kabhi
 * yahan ya API response mein nahi aati — sirf boolean status. */
const TESTED = {
  'rapidapi-runway': 'live-tested: quota HTTP 429 verified 18 Dec 2026',
  'free-moving-video': 'local-tested: real moving clip bani; live anonymous quota fail 19 Dec 2026',
  'hf-zerogpu': 'not live-tested: HF_TOKEN abhi set nahi',
  'free-ai-image': 'live-tested (non-generative animated visual)',
  'local-animated': 'live-tested (non-generative animated picture)',
};
const health = new Map();
function markProviderResult(name, ok, error) {
  if (!name) return;
  if (ok) { health.set(name, { lastOkAt: new Date().toISOString(), lastError: null, cooldownUntil: null }); return; }
  const msg = String((error && error.message) || error || '');
  const quota = /quota|zerogpu|\b429\b|exceeded|queue/i.test(msg) || (error && error.code === 'PROVIDER_QUOTA');
  const cooldownMs = quota ? Number(process.env.PROVIDER_QUOTA_COOLDOWN_MS || 30 * 60 * 1000) : 2 * 60 * 1000;
  health.set(name, { lastOkAt: (health.get(name) || {}).lastOkAt || null,
    lastError: msg.slice(0, 300), cooldownUntil: new Date(Date.now() + cooldownMs).toISOString() });
}
const PICTURE_PROVIDERS = ['free-ai-image', 'local-animated'];
const isPictureProvider = (name) => PICTURE_PROVIDERS.includes(name);
const isGenerativeVideoProvider = (name) => Boolean(CAPABILITIES[name] && CAPABILITIES[name].generativeVideo);
function providerAvailability(name) {
  if (isPictureProvider(name)) {
    return { configured: false, available: false, tested: TESTED[name] || 'disabled',
      availabilityReason: 'Tasveer animated karne wala provider band hai — ye asli moving AI video nahi hai, is liye Auto/explicit kabhi nahi chalega aur Completed kabhi nahi hoga.',
      lastError: null, cooldownUntil: null, lastOkAt: null };
  }
  const configured = isConfigured(name);
  const h = health.get(name) || {};
  const cooling = h.cooldownUntil && Date.parse(h.cooldownUntil) > Date.now();
  let reason = null;
  if (!configured) {
    reason = (name === 'free-moving-video' || name === 'hf-zerogpu')
      ? 'HF_TOKEN backend Environment Variables mein set nahi hai (free HF account, card nahi). Token frontend/chat mein kabhi na bhejein.'
      : 'API key backend Environment Variables mein set nahi hai.';
  } else if (cooling) {
    reason = `Provider quota/queue ki wajah se cooldown mein hai (${h.cooldownUntil} tak). Aakhri error: ${h.lastError || 'quota/queue'}`;
  }
  return { configured, available: configured && !cooling, tested: TESTED[name] || 'not live-tested from this code',
    availabilityReason: reason, lastError: h.lastError || null, cooldownUntil: cooling ? h.cooldownUntil : null,
    lastOkAt: h.lastOkAt || null };
}
const isAvailable = (name) => providerAvailability(name).available;

function listProviders() {
  return Object.entries(CAPABILITIES).map(([name, info]) => ({
    name,
    ...info,
    ...providerAvailability(name),
  }));
}

function getProvider(name) {
  const C = CLASSES[name];
  if (!C) throw new ProviderError('PROVIDER_NOT_CONFIGURED', `Unknown provider: ${name}`);
  return new C();
}

function isConfigured(name) {
  switch (name) {
    case 'omni':
      return Boolean(process.env.GOOGLE_GEMINI_API_KEY);
    case 'veo-ga':
      return Boolean(
        process.env.GOOGLE_CLOUD_PROJECT &&
          process.env.GOOGLE_APPLICATION_CREDENTIALS &&
          process.env.VEO_GA_GCS_BUCKET
      );
    case 'runway':
      return Boolean(process.env.RUNWAY_API_KEY);
    case 'kling':
      return Boolean(process.env.KLING_API_KEY);
    case 'luma':
      return Boolean(process.env.LUMA_API_KEY);
    case 'rapidapi-runway':
      return Boolean(process.env.RAPIDAPI_KEY);
    case 'hf-zerogpu':
      return Boolean(process.env.HF_TOKEN);
    case 'free-moving-video':
      // Anonymous ZeroGPU quota par inhisaar KHATAM: HF_TOKEN lazmi hai.
      return Boolean(process.env.HF_TOKEN);
    case 'free-ai-image':
    case 'local-animated':
      return false; // BAND: tasveer animated = asli moving video nahi, kabhi Completed nahi
    default:
      return false;
  }
}

const PROVIDER_ORDER = ['rapidapi-runway', 'hf-zerogpu', 'free-moving-video', 'omni', 'veo-ga', 'runway', 'kling', 'luma']; // sirf asli generative moving video; picture providers Auto chain mein NAHI

/** Sirf woh providers jin ki key asal mein set hai. */
function configuredProviders() {
  return PROVIDER_ORDER.filter((name) => isConfigured(name));
}
/** Configured + quota cooldown mein nahi — Auto chain sirf yehi chunti hai. */
function availableProviders() {
  return PROVIDER_ORDER.filter((name) => isAvailable(name));
}

function detectConfiguredProvider() {
  return configuredProviders()[0] || null;
}

/**
 * Effective/default provider: user ki pasand sirf tab jab woh configured
 * ho; warna pehla available generative provider; warna null (picture fallback band).
 * Ghair-configured provider (masalan omni baghair Gemini key) kabhi
 * default nahi banta — yahi 18 Dec 2026 ka asal bug tha.
 */
function resolveEffectiveProvider(preferred) {
  if (preferred && isGenerativeVideoProvider(preferred) && isAvailable(preferred)) return preferred;
  return availableProviders()[0] || null; // koi generative nahi to null — picture fallback kabhi nahi
}

/** Fallback chain: sirf asli generative providers. Aakhir mein kuch nahi = Failed. */
function nextFallbackProvider(current, tried = []) {
  const chain = availableProviders().filter((n) => n !== current && !tried.includes(n) && isGenerativeVideoProvider(n));
  return chain[0] || null; // quota khatam = koi picture fallback nahi, job Failed
}

/** Ek video kitni provider generations legi (har scene = 1 generation). */
function generationsNeeded(durationSeconds) {
  return sceneDurations(durationSeconds).length;
}

/** RapidAPI free plan ki maloom quota (18 Dec 2026 subscribed plan). */
const RAPIDAPI_MONTHLY_LIMIT = 5;
function quotaInfo(provider, durationSeconds) {
  if (provider !== 'rapidapi-runway') return null;
  const needed = generationsNeeded(durationSeconds);
  return {
    provider,
    monthlyLimit: RAPIDAPI_MONTHLY_LIMIT,
    generationsNeeded: needed,
    exceedsMonthlyLimit: needed > RAPIDAPI_MONTHLY_LIMIT,
    warning:
      needed > RAPIDAPI_MONTHLY_LIMIT
        ? `Quota warning: RapidAPI free plan mein mahinay ki sirf ${RAPIDAPI_MONTHLY_LIMIT} generations hain, ` +
          `lekin ${durationSeconds}s video ko ${needed} generations chahiyein — ye free quota mein poori nahi ban sakti. ` +
          'Pehle 8 second ki Test Video (1 generation) try karein. Quota khatam honay par paisay nahi kategay ' +
          '(koi card nahi laga). Doosra asli generative provider available ho to woh chalega, warna job asal quota error ke saath Failed hoga — tasveer animated karke success kabhi nahi hogi.'
        : `RapidAPI free plan: mahinay ki ${RAPIDAPI_MONTHLY_LIMIT} generations; ye ${durationSeconds}s video ${needed} generation(s) legi. ` +
          'Quota pehle se khatam ho to HTTP 429 aayega, paisay nahi kategay; doosra asli generative provider na ho to job Failed hoga, picture video success nahi hogi.',
  };
}

/** Scene durations: 8s->[8]; 30s->[8,8,8,6]; 60s->[8,8,8,8,8,8,8,4]. */
function sceneDurations(durationSeconds) {
  if (durationSeconds === 60) return [8, 8, 8, 8, 8, 8, 8, 4];
  if (durationSeconds === 30) return [8, 8, 8, 6];
  return [8];
}

/**
 * How many seconds the provider actually bills for, given the scene durations.
 * Each provider rounds differently: Omni charges exact seconds (3–15s clips),
 * Veo GA bills 4/6/8s steps, Runway bills 5s/10s (gen4_turbo) or exact 2–10s
 * (gen4.5), Kling bills exact seconds (3–30s), Luma bills 5s/9s clips.
 */
function billedSeconds(provider, durations, hasReferenceImage = false) {
  switch (provider) {
    case 'omni':
      return durations.reduce((a, b) => a + b, 0);
    case 'veo-ga':
      return durations.reduce((a, d) => a + (d <= 4 ? 4 : d <= 6 ? 6 : 8), 0);
    case 'runway':
      if (hasReferenceImage) {
        // gen4_turbo (image-to-video): 5s or 10s clips.
        return durations.reduce((a, d) => a + (d <= 5 ? 5 : 10), 0);
      }
      // gen4.5 (text-to-video): exact seconds, 2–10s.
      return durations.reduce((a, b) => a + b, 0);
    case 'kling':
      return durations.reduce((a, b) => a + b, 0);
    case 'luma':
      return durations.reduce((a, d) => a + (d <= 5 ? 5 : 9), 0);
    default:
      return durations.reduce((a, b) => a + b, 0);
  }
}

/**
 * Estimate the cost of ONE video. Computed ONLY from the verified rate card
 * above — a provider without a verified per-second USD rate returns
 * videoCostUsd null with an explanation. PKR is approximate (280 PKR/USD).
 */
function estimateCost({
  provider,
  quality = '720p',
  durationSeconds = 60,
  hasReferenceImage = false,
}) {
  const cap = CAPABILITIES[provider];
  const durations = sceneDurations(durationSeconds);
  const billed = billedSeconds(provider, durations, hasReferenceImage);

  let videoCostUsd = null;
  let rateNote = null;
  if (cap && cap.ratePerSecond) {
    let rate;
    if (provider === 'runway') {
      rate = hasReferenceImage
        ? cap.ratePerSecond.gen4_turbo
        : cap.ratePerSecond.gen4_5;
      rateNote = hasReferenceImage
        ? 'Runway gen4_turbo (image-to-video): $0.05/s.'
        : 'Runway gen4.5 (text-to-video): $0.12/s.';
    } else {
      rate = cap.ratePerSecond[quality] ?? cap.ratePerSecond['720p'];
      rateNote = `${cap.label} at ${quality}: $${rate}/s of video.`;
    }
    videoCostUsd = +(billed * rate).toFixed(2);
  }

  const videoCostPkr =
    videoCostUsd === null ? null : Math.round(videoCostUsd * PKR_PER_USD);

  return {
    provider,
    quality,
    durationSeconds,
    billedSeconds: billed,
    videoCostUsd,
    videoCostPkr,
    ttsCostUsd: 0,
    ttsNote:
      'Voice-over is ~$0 within the free tiers: ElevenLabs 10,000 credits/month (~10 min of audio) and Google Cloud TTS 1M Neural2/WaveNet characters/month (billing account required). Beyond that, check the TTS pricing pages.',
    totalUsd: videoCostUsd,
    totalPkr: videoCostPkr,
    currency: 'USD',
    pkrRate: PKR_PER_USD,
    pkrNote: 'PKR is approximate at 280 PKR/USD.',
    pricingUrl: cap ? cap.pricingUrl : null,
    note: videoCostUsd === null
      ? `${cap ? cap.label : provider} has no verified per-second USD rate in this repo — ${cap ? cap.costNote : 'verify the current rate on the provider pricing page before generating.'}`
      : `${rateNote} Estimate only — verify the current rate on the pricing page before generating.`,
  };
}

/**
 * Estimate the cost of ONE clip of `seconds` seconds at a quality.
 * Used for the /api/estimate breakdown (an 8s test clip and a 60s video).
 * Billed seconds use the same per-provider rounding as estimateCost.
 * PKR is computed from the UNROUNDED USD amount (Math.round(amount * 280)),
 * so e.g. 8s at 1080p ($0.832) gives PKR 233, matching the rounded USD $0.83.
 * A quality with no verified rate returns null amounts, never an invented price.
 */
function estimateCostForSeconds({
  provider,
  quality = '720p',
  seconds = 8,
  hasReferenceImage = false,
}) {
  const cap = CAPABILITIES[provider];
  const billed = billedSeconds(provider, [seconds], hasReferenceImage);
  const pricingUrl = cap ? cap.pricingUrl : null;
  const verifyNote =
    'Estimate only — verify the current rate on the pricing page before generating.';

  if (!cap || !cap.ratePerSecond) {
    return {
      durationSeconds: seconds,
      quality,
      billedSeconds: billed,
      videoCostUsd: null,
      videoCostPkr: null,
      pricingUrl,
      note: cap
        ? `${cap.label} has no verified per-second USD rate in this repo — ${cap.costNote} ${verifyNote}`
        : `Unknown provider ${provider}. ${verifyNote}`,
    };
  }

  let rate;
  let rateNote;
  if (provider === 'runway') {
    rate = hasReferenceImage
      ? cap.ratePerSecond.gen4_turbo
      : cap.ratePerSecond.gen4_5;
    rateNote = hasReferenceImage
      ? 'Runway gen4_turbo (image-to-video): $0.05/s.'
      : 'Runway gen4.5 (text-to-video): $0.12/s.';
  } else {
    rate = cap.ratePerSecond[quality];
    if (rate === undefined) {
      return {
        durationSeconds: seconds,
        quality,
        billedSeconds: billed,
        videoCostUsd: null,
        videoCostPkr: null,
        pricingUrl,
        note: `${cap.label} has no verified per-second USD rate for ${quality} in this repo — verify on the pricing page. ${verifyNote}`,
      };
    }
    rateNote = `${cap.label} at ${quality}: $${rate}/s of video.`;
  }

  const amount = billed * rate;
  const videoCostUsd = +amount.toFixed(2);
  const videoCostPkr = Math.round(amount * PKR_PER_USD);
  return {
    durationSeconds: seconds,
    quality,
    billedSeconds: billed,
    videoCostUsd,
    videoCostPkr,
    pricingUrl,
    note: `${rateNote} ${verifyNote}`,
  };
}

module.exports = {
  CLASSES,
  CAPABILITIES,
  PKR_PER_USD,
  listProviders,
  getProvider,
  isConfigured,
  detectConfiguredProvider,
  configuredProviders,
  availableProviders,
  providerAvailability,
  isAvailable,
  PICTURE_PROVIDERS,
  isPictureProvider,
  isGenerativeVideoProvider,
  markProviderResult,
  resolveEffectiveProvider,
  nextFallbackProvider,
  generationsNeeded,
  quotaInfo,
  RAPIDAPI_MONTHLY_LIMIT,
  PROVIDER_ORDER,
  sceneDurations,
  billedSeconds,
  estimateCost,
  estimateCostForSeconds,
};
