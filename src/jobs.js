'use strict';
/**
 * jobs.js — the pipeline worker.
 *
 * One job = one project, processed step by step:
 *   storyboard (already built at creation) →
 *   scenes_generating (one AI clip per scene via the configured provider) →
 *   voiceover (real TTS when a key exists, otherwise script-only) →
 *   music (library track or generated placeholder bed) →
 *   assembling (FFmpeg: xfade joins, captions, audio mix, optional 4K upscale) →
 *   complete
 *
 * DEMO MODE (DEMO_MODE=true, the default, or no provider configured):
 * the job stops after the storyboard and writes a real, downloadable
 * demo plan (storyboard JSON + a Markdown plan with the scene prompts and
 * instructions to connect a provider). Status becomes 'demo_complete'.
 * It NEVER writes a fake MP4.
 *
 * Errors go through queue.failJob (up to 2 automatic retries).
 */
const fs = require('fs');
const path = require('path');
const { initDb } = require('./db');
const queue = require('./queue');
const {
  getProjectWithScenes,
  updateProject,
  updateSceneClip,
  projectDir,
} = require('./projects');
const { getProvider, isConfigured, isAvailable, providerAvailability, markProviderResult, isPictureProvider, isGenerativeVideoProvider } = require('./providers');
const { ProviderError } = require('./providers/base');
const { generateVoiceover } = require('./voiceover');
const { getMusicBed } = require('./music');
const { assemble, probe } = require('./ffmpeg');
const hybrid = require('./hybrid');
const { validateClipVisuals, verifyMp4 } = require('./visual-validation');

const QUALITY_RESOLUTION = {
  '720p': { '9:16': [720, 1280], '16:9': [1280, 720] },
  '1080p': { '9:16': [1080, 1920], '16:9': [1920, 1080] },
  '4K': { '9:16': [1080, 1920], '16:9': [1920, 1080] }, // base 1080p, then upscale
};

function isDemoMode() {
  if (String(process.env.DEMO_MODE || '').toLowerCase() === 'true') return true;
  if (String(process.env.DEMO_MODE || '').toLowerCase() === 'false') return false;
  return true; // default: demo on
}

/** Hybrid resolve: FREE first. Paid provider kabhi automatic nahi —
 *  VIDEO_PROVIDER/settings mein paid ho tab bhi auto run free par jayega;
 *  paid sirf approval ke baad forcedProvider se chalta hai. */
function resolveProvider() {
  const envP = process.env.VIDEO_PROVIDER;
  if (envP && hybrid.isFreeProvider(envP) && isAvailable(envP) && hybrid.GENERATIVE_FREE.includes(envP) &&
      !(envP === 'rapidapi-runway' && hybrid.usageThisMonth(envP) >= 5)) {
    return { demo: false, providerName: envP };
  }
  if (isDemoMode()) {
    return { demo: true, providerName: null,
      reason: 'DEMO_MODE=true hai — storyboard plan banega, video nahi. Asli moving video ke liye DEMO_MODE=false aur generative provider chahiye; tasveer animated band hai' };
  }
  const db = initDb();
  const row = db.prepare("SELECT value FROM settings WHERE key = 'provider'").get();
  const preferred = row ? row.value : null;
  if (preferred && hybrid.isFreeProvider(preferred) && isAvailable(preferred) && hybrid.GENERATIVE_FREE.includes(preferred) &&
      !(preferred === 'rapidapi-runway' && hybrid.usageThisMonth(preferred) >= 5)) {
    return { demo: false, providerName: preferred };
  }
  // FREE pehle, sirf ASLI generative video: RapidAPI quota, phir HF
  // ZeroGPU Wan 2.2. Animated tasveer (free-ai-image/local) automatic
  // fallback NAHI hai — woh sirf tab jab user khud woh provider chunay.
  for (const name of hybrid.GENERATIVE_FREE) {
    if (!isAvailable(name)) continue;
    if (name === 'rapidapi-runway' && hybrid.usageThisMonth(name) >= 5) continue;
    return { demo: false, providerName: name };
  }
  // Koi generative provider configured/available nahi: LTX par andha
  // inhisaar khatam. Job wazeh wajah ke saath Failed hoga (ya paid
  // candidate ho to pehle ijazat mangi jayegi) — slideshow success nahi.
  const reasons = hybrid.GENERATIVE_FREE.map((n) => `${n}: ${providerAvailability(n).availabilityReason || 'available nahi'}`).join(' | ');
  return { demo: false, providerName: null, unavailable: true,
    reason: `Koi asli generative AI video provider available nahi hai. ${reasons}` };
}

/** Free generative quota khatam + paid configured: job roko, ijazat mango.
 *  Paid request bilkul nahi bheji jati jab tak owner Approve na kare. */
function pauseForPaidApproval(job, project, reason) {
  const candidate = hybrid.paidCandidate();
  if (!candidate) return null;
  let approval = hybrid.getApprovalByJob(job.id);
  if (!approval || approval.status !== 'pending') {
    hybrid.createPaidApproval({ jobId: job.id, provider: candidate,
      durationSeconds: project.durationSeconds, quality: project.quality,
      hasReferenceImage: Boolean(project.characterId) });
    approval = hybrid.getApprovalByJob(job.id);
  }
  const pub = hybrid.publicApproval(approval);
  queue.updateJob(job.id, { status: 'awaiting_paid_approval', provider_used: candidate,
    error: reason, current_step: `Free quota khatam. Paid provider ${pub.providerLabel} (${pub.model}) ${project.durationSeconds}s ${project.quality} = ${pub.costDisplay}. Ijazat ke baghair koi paid request nahi jayegi.` });
  return { awaitingPaidApproval: true, approval: pub };
}

function isQuotaError(err) {
  if (err && err.code === 'PROVIDER_QUOTA') return true;
  return /\b429\b|quota|zerogpu|exceeded the monthly|insufficient.*credit/i.test(
    String((err && err.message) || err || '')
  );
}

function flowPackLines(project) {
  const scenes = project.storyboard.scenes;
  const lines = [];
  lines.push('## Google Flow manual prompts — ye AUTOMATIC fallback NAHI hai');
  lines.push('Website Flow se khud video nahi banati. Neeche sirf copy-paste prompts hain jo aap ko khud Google Flow mein chala kar clips download karne hongay.');
  lines.push('');
  lines.push('Unlimited free AI video kahin nahi milti — har clip ka kharcha hota hai.');
  lines.push('Sab se behtar free rasta Google Flow hai: roz 50 credits/Gmail, Veo 3.1-Lite');
  lines.push('8s clip = 10 credits, yani roz 5 clips/Gmail. Is project ke ' + scenes.length +
    ' scenes = ' + scenes.length * 10 + ' credits.');
  lines.push('');
  lines.push('Har scene ke liye: Flow mein reference picture ingredient add karo,');
  lines.push('Veo 3.1-Lite, 9:16, 8s chuno, neechay wala prompt paste karo, clip bantay');
  lines.push('hi save/download kar lo. Dressing har clip mein bilkul same rakho.');
  lines.push('Ek clip mein sirf ek banda bolay, Urdu lafz pooray aur sahi, galat lafz');
  lines.push('wala clip reject kar do. Chehra har clip mein check karo.');
  lines.push('');
  for (const s of scenes) {
    const dlg = (s.dialogue || [])[0];
    lines.push('### Flow Scene ' + (s.index + 1) + ' — copy-paste prompt');
    lines.push('');
    lines.push('```');
    lines.push('Vertical 9:16, 8 seconds, realistic cinematic, natural light. ' +
      project.storyboard.characterLock);
    lines.push('Setting: ' + s.setting + '. Action: ' + s.action +
      '. Camera: ' + s.cameraMovement + '.');
    if (dlg) {
      lines.push('Only ' + dlg.character + ' speaks, in clear Pakistani Urdu, ' +
        'exactly these words, nothing extra: "' + dlg.line + '"');
    } else {
      lines.push('No dialogue in this clip, ambient sound only.');
    }
    lines.push('Same face, same clothes in every clip. No text, no watermark, no logo.');
    lines.push('```');
    lines.push('');
  }
  lines.push('## Urdu narration (alag se record/TTS karo, phir clips par lagao)');
  lines.push('');
  for (const s of scenes) lines.push('- Scene ' + (s.index + 1) + ': ' + s.narration);
  lines.push('');
  lines.push('## Assembly checklist');
  lines.push('');
  lines.push('1. Clips tartib se joro, pehlay 1-2s mein sab se strong moment + bara text.');
  lines.push('2. Urdu subtitles bilkul wohi lafz jo bolay gaye, screen ke andar.');
  lines.push('3. Music halka, awaaz ke neechay. Export 1080x1920, 30fps, MP4.');
  lines.push('4. Upload se pehle SAR 1:1 / DAR 9:16 check, phir 22:09 PKT Public.');
  lines.push('');
  return lines;
}

function demoPlanMarkdown(project, providerInfo) {
  const lines = [];
  lines.push(`# ${project.title} — Demo Plan (NOT a video)`);
  lines.push('');
  lines.push('> **Demo Mode:** no AI video provider is connected, so no video was generated.');
  lines.push('> This file is the real storyboard + scene prompts for your project. Connect a');
  lines.push('> provider (see README.md) and re-run the job to generate real AI clips.');
  lines.push('');
  lines.push(`- **Story:** ${project.prompt}`);
  lines.push(`- **Mode:** ${project.mode} | **Duration:** ${project.durationSeconds}s | **Aspect:** ${project.aspect} | **Quality:** ${project.quality} | **Language:** ${project.language}`);
  lines.push(`- **Why demo:** ${providerInfo.reason}.`);
  lines.push('');
  lines.push('## Character lock');
  lines.push('');
  lines.push('```');
  lines.push(project.storyboard.characterLock);
  lines.push('```');
  lines.push('');
  lines.push('## Scenes');
  lines.push('');
  for (const s of project.storyboard.scenes) {
    lines.push(`### Scene ${s.index + 1} — ${s.startSec}s–${s.endSec}s`);
    lines.push('');
    lines.push(`- **Setting:** ${s.setting}`);
    lines.push(`- **Action:** ${s.action}`);
    lines.push(`- **Camera:** ${s.cameraMovement} | **Transition:** ${s.transition}`);
    lines.push(`- **Narration (${project.language}):** ${s.narration}`);
    if (s.narrationVoice) {
      lines.push(`  - Narration voice: ${s.narrationVoice.provider} / ${s.narrationVoice.voiceId}`);
    }
    for (const d of s.dialogue || []) {
      lines.push(`- **Dialogue — ${d.character} (${d.startSec}s–${d.endSec}s, ${d.voiceProvider} / ${d.voiceId}):** ${d.line}`);
    }
    lines.push(`- **Video prompt:** ${s.videoPrompt}`);
    lines.push(`- **Negative prompt:** ${s.negativePrompt}`);
    lines.push('');
  }
  lines.push(...flowPackLines(project));
  lines.push('## How to generate the real video');
  lines.push('');
  lines.push('1. Get an API key for one provider (Google AI Studio for Gemini Omni Flash is the cheapest start — get a Gemini API key, enable billing, and check the cost estimate at GET /api/estimate first).');
  lines.push('2. Put it in `.env` (GOOGLE_GEMINI_API_KEY=...) and set DEMO_MODE=false.');
  lines.push('3. Restart the server and create the project again (or re-queue this job).');
  lines.push('4. The pipeline will generate one clip per scene, add per-character voice-over + music, and export one MP4.');
  lines.push('');
  return lines.join('\n');
}

async function runDemoJob(job, project, reasonOverride) {
  const dir = projectDir(project.id);
  const planPath = path.join(dir, 'demo-plan.md');
  const providerInfo = reasonOverride
    ? { demo: true, reason: reasonOverride }
    : resolveProvider();
  fs.writeFileSync(planPath, demoPlanMarkdown(project, providerInfo), 'utf8');
  updateProject(project.id, {
    status: 'demo',
    demo: 1,
    demo_output_path: planPath,
  });
  queue.updateJob(job.id, { status: 'demo_complete', progress: 100, current_step: 'demo plan ready' });
  return { demo: true, demoOutputPath: planPath };
}

/** Reference image handling: Omni / Veo GA / Runway accept local files; Kling/Luma need a public URL. */
function referenceImageFor(providerName, character) {
  if (!character) return null;
  const localPath = character.image_path;
  if (['omni', 'veo-ga', 'runway', 'rapidapi-runway', 'hf-zerogpu'].includes(providerName)) return localPath;
  // Kling / Luma: only a public URL works; local files are skipped honestly.
  if (/^https?:\/\//i.test(localPath)) return localPath;
  return null;
}

/** Ek scene ki generation: quota par retry NAHI (quota aur kharch hoga),
 *  aarzi/provider error par 2 martaba dobara koshish, phir fallback chain. */
async function generateClipWithRetry(provider, args, jobId, sceneNo, total, providerName) {
  let lastErr;
  const maxAttempts = hybrid.isPaidProvider(providerName) ? 1 : 2; // paid retry = dohra kharcha, mana hai
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await provider.generateClip(args);
    } catch (err) {
      lastErr = err;
      if (isQuotaError(err) || ['PROVIDER_NOT_CONFIGURED','PROVIDER_QUOTA','PROVIDER_TIMEOUT','NO_VISUAL','VISUAL_VALIDATION_FAILED'].includes(err && err.code)) throw err;
      if (attempt < maxAttempts) {
        queue.updateProgress(jobId, 10, `scene ${sceneNo}/${total} error, retry ${attempt}/2: ${String(err.message || err).slice(0, 120)}`);
        await new Promise((r) => setTimeout(r, 2000 * attempt));
      }
    }
  }
  throw lastErr;
}

async function processJob(jobId, forcedProvider = null, triedProviders = []) {
  const job = queue.getJob(jobId);
  if (!job) throw new Error(`Job not found: ${jobId}`);
  const project = getProjectWithScenes(job.projectId);
  if (!project) throw new Error(`Project not found for job ${jobId}`);
  if (!project.storyboard) throw new Error(`Project ${project.id} has no storyboard`);

  const dir = projectDir(project.id);
  const clipsDir = path.join(dir, 'clips');
  const tmpDir = path.join(dir, 'tmp');
  fs.mkdirSync(clipsDir, { recursive: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  let hasReferenceImage = false;
  try {
    // PICTURE PROVIDER BAND: purana queued job / explicit select bhi
    // kabhi Completed nahi hoga — seedha Failed, koi fallback nahi.
    const pictureAsked = isPictureProvider(forcedProvider) ? forcedProvider
      : (!forcedProvider && isPictureProvider(job.providerUsed) ? job.providerUsed : null);
    if (pictureAsked) {
      throw new ProviderError('PICTURE_PROVIDER_DISABLED',
        `Tasveer animated karne wala provider (${pictureAsked}) band hai. Ye asli moving AI video nahi hai, is liye job Failed hai aur Completed kabhi nahi hoga. Sirf asli generative moving provider par video banegi; quota khatam ho to bhi job Failed hoga, picture fallback nahi chalega.`);
    }
    // ---- Demo Mode: storyboard + plan only, never a fake video. ----
    // Approved paid job: provider_used mein paid provider set hota hai.
    if (!forcedProvider && job.providerUsed && hybrid.isPaidProvider(job.providerUsed)) {
      const ap = hybrid.getApprovalByJob(job.id);
      if (ap && ap.status === 'approved') forcedProvider = job.providerUsed;
    }
    // Free generative pehle. Paid approval sirf tab jab free generative
    // quota khatam ho (catch mein); picture fallback kabhi nahi.
    const resolved = forcedProvider
      ? { demo: false, providerName: forcedProvider }
      : resolveProvider();
    // BACKEND PAID GATE: ijazat consumed kiye baghair paid provider call namumkin.
    if (hybrid.isPaidProvider(resolved.providerName)) {
      if (!hybrid.consumePaidApproval(job.id, resolved.providerName)) {
        const paused = pauseForPaidApproval(job, project,
          'Paid provider ke liye owner ki ijazat nahi mili — koi paid request nahi bheji gayi.');
        if (paused) return paused;
        throw new Error('PAID_NO_RETRY: paid approval nahi hai, paid request nahi bheji gayi.');
      }
    }
    if (resolved.demo) {
      queue.updateProgress(job.id, 50, 'demo mode — writing storyboard plan');
      return await runDemoJob(job, project);
    }
    if (resolved.unavailable || !resolved.providerName) {
      const paused = pauseForPaidApproval(job, project,
        `${resolved.reason} Paid provider sirf aap ki ijazat se chalega; baghair ijazat koi paid request nahi jayegi.`);
      if (paused) return paused;
      throw new ProviderError('PROVIDER_NOT_CONFIGURED',
        `${resolved.reason} Hal: HF_TOKEN (free HF account) Render Environment Variables mein lagayein, ` +
        'RapidAPI quota reset ka intezaar karein, ya paid provider ki qeemat dekh kar ijazat dein. ' +
        'Asli MP4 nahi bani, is liye job Successful nahi dikhaya gaya.');
    }

    const providerName = resolved.providerName;
    const provider = getProvider(providerName);
    queue.updateJob(job.id, { provider_used: providerName });
    queue.updateProgress(job.id, 5, `provider: ${providerName}`);

    // Character reference image (if any).
    let character = null;
    if (project.characterId) {
      const db = initDb();
      const row = db.prepare('SELECT * FROM characters WHERE id = ?').get(project.characterId);
      if (row) {
        character = {
          id: row.id,
          name: row.name,
          description: row.description,
          image_path: row.image_path,
        };
      }
    }
    const referenceImagePath = referenceImageFor(providerName, character);
    hasReferenceImage = Boolean(character && character.image_path);
    const refNote = character && !referenceImagePath
      ? ' (reference image skipped: this provider needs a public image URL; character-lock text is still in every prompt)'
      : '';

    // ---- 1) Generate one clip per scene. ----
    queue.updateProgress(job.id, 10, 'scenes_generating');
    const clips = [];
    const scenes = project.scenes;
    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i];
      const pct = 10 + Math.round(((i + 1) / scenes.length) * 45);
      queue.updateProgress(job.id, pct, `generating scene ${i + 1}/${scenes.length}${refNote}`);
      const sbScene = (project.storyboard.scenes || [])[i] || {};
      hybrid.recordUsage(providerName, job.id, 1, 'attempt');
      const result = await generateClipWithRetry(provider, {
        sceneIndex: i,
        sceneTitle: `Scene ${i + 1}`,
        narration: sbScene.narration || '',
        scenePrompt: scene.videoPrompt,
        negativePrompt: scene.negativePrompt,
        referenceImagePath,
        aspect: project.aspect,
        quality: project.quality,
        durationSec: scene.endSec - scene.startSec,
        outDir: clipsDir,
        mode: project.mode,
        storyPrompt: project.prompt,
      }, job.id, i + 1, scenes.length, providerName);
      // VISUAL VALIDATION: asal manzar hai ya gradient/caption-only?
      const visual = await validateClipVisuals(result.clipPath, { requireMotion: true }); // Completed sirf asli motion par
      if (!visual.ok) {
        throw new ProviderError('VISUAL_VALIDATION_FAILED',
          `Scene ${i + 1} visual validation FAIL (${providerName}): ${visual.reasons.join('; ')}. ` +
          `Metrics: colours=${visual.metrics.uniqueColours}, edge=${visual.metrics.edgeEnergy}, topColour=${visual.metrics.topColourShare}. ` +
          'Ye clip asal AI manzar nahi hai, is liye successful nahi dikhayi jayegi.');
      }
      queue.updateProgress(job.id, pct, `scene ${i + 1}/${scenes.length} visual validation PASS (colours=${visual.metrics.uniqueColours}, edge=${visual.metrics.edgeEnergy})`);
      markProviderResult(providerName, true);
      updateSceneClip(scene.id, { clip_path: result.clipPath, clip_status: 'done' });
      const info = await probe(result.clipPath).catch(() => ({ width: 0, height: 0 }));
      clips.push({
        path: result.clipPath,
        durationSec: scene.endSec - scene.startSec,
        transition: scene.transition,
        sourceWidth: info.width || 0,
        sourceHeight: info.height || 0,
      });
    }

    // ---- 2) Voice-over: narration (narrator voice) + dialogue (each
    // character's own voice), each placed at its scene time. Without a TTS
    // key this is script-only — no fake audio. ----
    queue.updateProgress(job.id, 60, 'voiceover');
    let voiceTracks = [];
    if (project.voiceover) {
      const sbScenes = project.storyboard.scenes;
      const segments = [];
      for (const s of sbScenes) {
        segments.push({
          text: s.narration,
          startSec: s.narrationStartSec != null ? s.narrationStartSec : s.startSec,
          endSec: s.narrationEndSec != null ? s.narrationEndSec : s.startSec + (s.endSec - s.startSec) * 0.45,
          role: 'narration',
          character: 'Narrator',
          voice: s.narrationVoice || { provider: 'google-tts', voiceId: 'ur-IN-Wavenet-B', pitch: 0 },
        });
        for (const d of s.dialogue || []) {
          segments.push({
            text: d.line,
            startSec: d.startSec,
            endSec: d.endSec,
            role: 'dialogue',
            character: d.character,
            voice: { provider: d.voiceProvider || 'google-tts', voiceId: d.voiceId, pitch: 0 },
          });
        }
      }
      const vo = await generateVoiceover({
        segments,
        language: project.language,
        outDir: dir,
        tmpDir,
      });
      voiceTracks = vo.voiceTracks || []; // [] in script-only mode — honest, no fake audio
    }

    // ---- 3) Music bed. ----
    queue.updateProgress(job.id, 70, 'music');
    let musicPath = null;
    if (project.music) {
      const bed = await getMusicBed({ durationSec: project.durationSeconds, outDir: dir });
      musicPath = bed.musicPath;
    }

    // ---- 4) Assemble. ----
    queue.updateProgress(job.id, 78, 'assembling');
    // If the provider already delivered 4K frames (e.g. Omni 4K upscaling),
    // export at 4K without a second FFmpeg upscale and label it honestly.
    const delivered4K =
      project.quality === '4K' &&
      clips.length > 0 &&
      clips.every((c) => Math.max(c.sourceWidth || 0, c.sourceHeight || 0) >= 3840);
    let width;
    let height;
    let upscale4K;
    if (delivered4K) {
      const res4k = { '9:16': [2160, 3840], '16:9': [3840, 2160] };
      [width, height] = res4k[project.aspect] || res4k['9:16'];
      upscale4K = false;
    } else {
      const res = QUALITY_RESOLUTION[project.quality] || QUALITY_RESOLUTION['1080p'];
      [width, height] = res[project.aspect] || res['9:16'];
      upscale4K = project.quality === '4K';
    }
    // Captions cover BOTH narration and dialogue (with the speaker's name).
    const captions = [];
    for (const s of project.storyboard.scenes) {
      captions.push({
        startSec: s.narrationStartSec != null ? s.narrationStartSec : s.startSec,
        endSec: s.narrationEndSec != null ? s.narrationEndSec : s.endSec,
        text: s.narration,
      });
      for (const d of s.dialogue || []) {
        captions.push({ startSec: d.startSec, endSec: d.endSec, text: `${d.character}: ${d.line}` });
      }
    }
    const outputPath = path.join(dir, 'output.mp4');
    const assembled = await assemble({
      clips,
      captions,
      voiceTracks,
      musicPath,
      outputPath,
      width,
      height,
      fps: 30,
      upscale4K,
      upscaleNote: delivered4K ? '4K output upscaled by the video provider (not native 4K)' : null,
      aspect: project.aspect,
      tmpDir,
    });

    // MP4 verification lazmi: file/size/duration/aspect/motion pass
    // honay par hi Completed. Slideshow/gradient kabhi success nahi.
    const finalVisual = await verifyMp4(outputPath, {
      expectedDurationSec: project.durationSeconds, aspect: project.aspect,
      requireMotion: true, // picture/slideshow final MP4 kabhi Completed nahi
    });
    if (!finalVisual.ok) {
      const rejected = outputPath.replace(/\.mp4$/, '.rejected.mp4');
      try { fs.renameSync(outputPath, rejected); } catch (_) {}
      throw new ProviderError('VISUAL_VALIDATION_FAILED',
        `Final MP4 verification FAIL: ${finalVisual.reasons.join('; ')}. ` +
        'Gradient/caption-only/slideshow file ko successful generation nahi dikhaya gaya.');
    }
    if (!isGenerativeVideoProvider(providerName)) {
      throw new ProviderError('PICTURE_PROVIDER_DISABLED',
        `Provider ${providerName} asli generative moving video nahi hai — job Completed nahi ho sakta.`);
    }
    updateProject(project.id, {
      status: 'complete',
      output_path: outputPath,
      upscaled_4k: assembled.upscaled4K || delivered4K ? 1 : 0,
    });
    queue.updateJob(job.id, { status: 'complete', progress: 100, current_step: `complete — provider: ${providerName} (asli generative moving video) — motion validation PASS` });
    return { demo: false, outputPath, providerName, upscaled4K: assembled.upscaled4K || delivered4K };
  } catch (err) {
    if (err && err.code === 'PICTURE_PROVIDER_DISABLED') {
      queue.updateJob(job.id, { status: 'failed', error: err.message, current_step: 'failed — picture provider band hai' });
      updateProject(project.id, { status: 'failed', error: err.message });
      throw err;
    }
    const current = forcedProvider || resolveProvider().providerName || 'none';
    if (current !== 'none') markProviderResult(current, false, err);
    if (hybrid.isPaidProvider(current)) {
      // Paid fail: automatic retry / doosra paid provider bilkul nahi.
      // Nayi koshish ke liye nayi ijazat lazmi hai.
      err = new Error(`PAID_NO_RETRY: Paid provider ${current} fail hua (${String(err.message || err).slice(0, 200)}). Dobara koshish ke liye nayi ijazat chahiye; picture fallback band hai.`);
    } else if (err instanceof ProviderError || isQuotaError(err)) {
      const asalError = current === 'none' ? String(err.message || err)
        : isQuotaError(err) && current === 'rapidapi-runway'
        ? `Quota Exceeded: RapidAPI free plan ka quota khatam hai (5 generations/month). Asal error: ${String(err.message || err).slice(0, 220)}. Paisay nahi katay.`
        : `${current} fail hua. Asal error: ${String(err.message || err).slice(0, 300)}`;
      // 1) Doosra FREE generative provider (HF ZeroGPU Wan 2.2).
      // Animated tasveer automatic fallback NAHI hai.
      if (current !== 'hf-zerogpu' && !triedProviders.includes('hf-zerogpu') && isAvailable('hf-zerogpu')) {
        const reason = `${asalError} Ab doosray free generative provider (HF ZeroGPU Wan 2.2, asli moving video) se koshish ho rahi hai.`;
        queue.updateJob(job.id, { error: reason });
        queue.updateProgress(job.id, 12, reason);
        return await processJob(job.id, 'hf-zerogpu', [...triedProviders, current]);
      }
      if (current !== 'rapidapi-runway' && !triedProviders.includes('rapidapi-runway') &&
          isAvailable('rapidapi-runway') && hybrid.usageThisMonth('rapidapi-runway') < 5) {
        const reason = `${asalError} Ab doosray configured free provider (RapidAPI Runway) se koshish ho rahi hai.`;
        queue.updateJob(job.id, { error: reason });
        queue.updateProgress(job.id, 12, reason);
        return await processJob(job.id, 'rapidapi-runway', [...triedProviders, current]);
      }
      if (current !== 'free-moving-video' && !triedProviders.includes('free-moving-video') && isAvailable('free-moving-video')) {
        const reason = `${asalError} Ab free LTX-Video (asli moving video, $0) se koshish ho rahi hai.`;
        queue.updateJob(job.id, { error: reason });
        queue.updateProgress(job.id, 12, reason);
        return await processJob(job.id, 'free-moving-video', [...triedProviders, current]);
      }
      // 2) Free bhi fail + paid configured: ijazat mango, paid auto nahi.
      if (hybrid.paidCandidate() && !triedProviders.includes('paid-approval')) {
        const paused = pauseForPaidApproval(job, project,
          `${asalError} Free generative providers khatam/configured nahi. Paid provider sirf aap ki ijazat se chalega.`);
        if (paused) return paused;
      }
      // 3) Animated tasveer KABHI nahi banegi — Auto, explicit, retry, sab band.
      // 4) Kuch nahi bana: wazeh FAIL, jhooti kamyabi nahi.
      err = new Error(`${asalError} Asli moving AI video nahi ban saki, is liye slideshow ko successful nahi dikhaya gaya. ` +
        'Hal: HF_TOKEN (free HF account) Render env mein lagayein taake ZeroGPU Wan 2.2 chalay, RapidAPI quota reset ka intezaar karein, ya paid provider ki qeemat dekh kar ijazat dein.');
    }
    const { willRetry } = queue.failJob(job.id, err);
    if (willRetry) {
      // Re-raise so the worker loop logs it; the job is already re-queued.
      throw new Error(`Job ${jobId} failed (will retry): ${err.message}`);
    }
    updateProject(project.id, { status: 'failed', error: err.message });
    throw err;
  }
}

/** Background worker loop: claim jobs and process them one at a time. */
function startWorker({ pollMs = 5000 } = {}) {
  try { queue.recoverStaleJobs(); } catch (_) {}
  let running = false;
  let timer = null;
  let stopped = false;

  async function tick() {
    if (stopped || running) return;
    const job = queue.claimNext();
    if (!job) return;
    running = true;
    try {
      const timeoutMs = Number(process.env.JOB_TIMEOUT_MS || 25 * 60 * 1000);
      await Promise.race([
        processJob(job.id),
        new Promise((_, reject) => setTimeout(() =>
          reject(new Error(`JOB_TIMEOUT: job ${Math.round(timeoutMs / 60000)} minute mein mukammal nahi hua (provider queue/quota). Job Failed hai, dobara Retry karein.`)), timeoutMs)),
      ]);
    } catch (err) {
      if (/JOB_TIMEOUT/.test(err.message || '')) {
        try { queue.updateJob(job.id, { status: 'failed', error: err.message, current_step: 'failed (timeout)' }); } catch (_) {}
      }
      console.error(`[worker] job ${job.id} error:`, err.message);
    } finally {
      running = false;
    }
  }

  timer = setInterval(tick, pollMs);
  tick(); // first check immediately
  return {
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
    },
  };
}

module.exports = { processJob, startWorker, isDemoMode, resolveProvider, isQuotaError, flowPackLines, pauseForPaidApproval };
