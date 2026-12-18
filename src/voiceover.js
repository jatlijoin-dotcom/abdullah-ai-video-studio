'use strict';
/**
 * voiceover.js — per-character voice-over for the storyboard's narration
 * and dialogue lines.
 *
 * Every audio segment gets ITS OWN voice:
 *   - each dialogue line is spoken by its character's voice
 *     (character profile: voice_provider + voice_id, else the per-language default)
 *   - narration is spoken by the narrator voice
 *     (settings narrator_voice_provider / narrator_voice_id, else the default)
 * Segments are synthesised separately, then each voice's lines are placed
 * at their scene times (adelay) into one timed track per voice. The jobs
 * pipeline mixes those voice tracks with the music bed and the clip audio.
 *
 * Supported TTS providers (real, key-based):
 *   - ElevenLabs (ELEVENLABS_API_KEY, voice_id per character): multilingual
 *     model eleven_multilingual_v2, works for Urdu / Hindi / English.
 *     Free tier: 10,000 credits/month (~10 min of audio). NO commercial
 *     licence on the free tier; Starter is ~$5–6/month.
 *   - Google Cloud Text-to-Speech (GOOGLE_TTS_API_KEY, voice name per
 *     character): language codes ur-IN / hi-IN / en-US.
 *     NOTE: Google Cloud TTS offers Urdu ONLY as ur-IN (Urdu, India) —
 *     there is NO ur-PK locale. Urdu voices on Google: ur-IN-Standard-A/B,
 *     ur-IN-Wavenet-A/B. A Pakistani-accent Urdu voice is available from
 *     Microsoft Azure (ur-PK-UzmaNeural / ur-PK-AsadNeural) or ElevenLabs.
 *     Free tier: 4M Standard / 1M WaveNet/Neural2 characters per month
 *     (a billing account is required even for the free tier).
 *
 * NO key configured → NO fake audio. The function writes the full script
 * (segments + timings + voice assignments) as JSON (status 'script-only')
 * and returns voiceTracks: [] — the pipeline and the frontend say so
 * honestly. The user can then record the lines or plug in a TTS key later.
 *
 * Google Translate TTS is NOT a production provider here. It is used ONLY
 * in test-audio-pipeline.js as a free test harness to prove the
 * timing/mixing/caption mechanism end-to-end. It must never be wired into
 * this file or the production voice-over path.
 */
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const { spawn } = require('node:child_process');
const { runFfmpeg } = require('./ffmpeg');
const { DEFAULT_VOICES } = require('./storyboard');

// Google Cloud TTS language codes. Urdu is ur-IN only — there is no ur-PK locale.
// Default voices live in storyboard.js (single source of truth).
const TTS_LANG = { ur: 'ur-IN', hi: 'hi-IN', en: 'en-US' };

// Piper local Urdu voice (free, no key/quota). Roman Urdu lines ko pehle
// Urdu script mein badla jata hai warna model lafz bigaad deta hai.
const URDU_SCRIPT = {
  'Ruko! Ye kahani aap ko end tak baandh kar rakhegi.': 'رکو! یہ کہانی آپ کو آخر تک باندھ کر رکھے گی۔',
  'Ek aisi kahani, jo aap kabhi nahi bhoolenge.': 'ایک ایسی کہانی، جو آپ کبھی نہیں بھولیں گے۔',
  'Ek din, Abdullah ek naye safar par nikla.': 'ایک دن، عبداللہ ایک نئے سفر پر نکلا۔',
  'Gaon mein ek bahadur ladka rehta tha — Abdullah.': 'گاؤں میں ایک بہادر لڑکا رہتا تھا، عبداللہ۔',
  'Rasta mushkil tha, lekin us ne himmat nahi haari.': 'راستہ مشکل تھا، لیکن اس نے ہمت نہیں ہاری۔',
  'Aage badhte hue, use ek ajeeb si awaaz sunai di.': 'آگے بڑھتے ہوئے، اسے ایک عجیب سی آواز سنائی دی۔',
  'Achanak, us ke saamne ek bada khatra aa gaya.': 'اچانک، اس کے سامنے ایک بڑا خطرہ آ گیا۔',
  'Tabhi sab kuch badal gaya — mushkil us ke saamne thi.': 'تبھی سب کچھ بدل گیا، مشکل اس کے سامنے تھی۔',
  'Abdullah darr gaya, lekin us ne peeche hatne se inkaar kar diya.': 'عبداللہ ڈر گیا، لیکن اس نے پیچھے ہٹنے سے انکار کر دیا۔',
  'Mushkil lamha tha, magar us ka dil mazboot tha.': 'مشکل لمحہ تھا، مگر اس کا دل مضبوط تھا۔',
  'Phir us ne ek aisi himmat dikhai ke sab hairan reh gaye.': 'پھر اس نے ایک ایسی ہمت دکھائی کہ سب حیران رہ گئے۔',
  'Us lamhe mein, us ne faisla kar liya — ab peeche nahi hatna.': 'اس لمحے میں، اس نے فیصلہ کر لیا، اب پیچھے نہیں ہٹنا۔',
  'Aur phir, Abdullah ne woh kar dikhaya jo koi soch bhi nahi sakta tha!': 'اور پھر، عبداللہ نے وہ کر دکھایا جو کوئی سوچ بھی نہیں سکتا تھا!',
  'Aakhir mein, us ki bahaduri ne sab kuch badal diya.': 'آخر میں، اس کی بہادری نے سب کچھ بدل دیا۔',
  'Moral: sachhi bahaduri dil mein hoti hai, taqat mein nahi.': 'سبق: سچی بہادری دل میں ہوتی ہے، طاقت میں نہیں۔',
  'Agar kahani pasand aayi to like karein aur subscribe karein — Abdullah Ki Duniya.': 'اگر کہانی پسند آئی تو لائک کریں اور سبسکرائب کریں، عبداللہ کی دنیا۔',
  'Aaj ka din meri zindagi badal dega!': 'آج کا دن میری زندگی بدل دے گا!',
  'Beta, sambhal kar jana, main dua karoon ga.': 'بیٹا، سنبھال کر جانا، میں دعا کروں گا۔',
  'Beta, gaon ke log tum par fakhar karte hain.': 'بیٹا، گاؤں کے لوگ تم پر فخر کرتے ہیں۔',
  'Abbu, aap ki dua saath hai to kuch mushkil nahi.': 'ابو، آپ کی دعا ساتھ ہے تو کچھ مشکل نہیں۔',
  'Rasta mushkil hai, lekin main rukoon ga nahi.': 'راستہ مشکل ہے، لیکن میں رکوں گا نہیں۔',
  'Himmat mat haarna, beta, main tumhare saath hoon.': 'ہمت مت ہارنا، بیٹا، میں تمہارے ساتھ ہوں۔',
  'Ye kya hai? Aage khatra hai!': 'یہ کیا ہے؟ آگے خطرہ ہے!',
  'Beta, peeche hat jao, ye khatarnak hai!': 'بیٹا، پیچھے ہٹ جاؤ، یہ خطرناک ہے!',
  'Main darr raha hoon, lekin Abbu ko akela nahi chhod sakta.': 'میں ڈر رہا ہوں، لیکن ابو کو اکیلا نہیں چھوڑ سکتا۔',
  'Beta, main yahin hoon, himmat rakho!': 'بیٹا، میں یہیں ہوں، ہمت رکھو!',
  'Ab bas! Ab main peeche nahi hatoon ga.': 'اب بس! اب میں پیچھے نہیں ہٹوں گا۔',
  'Shabash beta, mujhe tum par fakhar hai.': 'شاباش بیٹا، مجھے تم پر فخر ہے۔',
  'Abbu, main aa gaya! Aap ko kuch nahi hoga!': 'ابو، میں آ گیا! آپ کو کچھ نہیں ہوگا!',
  'Beta, tum ne kar dikhaya, tum bahadur ho!': 'بیٹا، تم نے کر دکھایا، تم بہادر ہو!',
  'Mera beta mera fakhar hai.': 'میرا بیٹا میرا فخر ہے۔',
  'Maa baap ki dua hi sab se badi taqat hai.': 'ماں باپ کی دعا ہی سب سے بڑی طاقت ہے۔',
};
function piperModel(language) {
  if (language === 'ur') return process.env.PIPER_MODEL_UR || '/app/piper/ur_PK-fasih-medium.onnx';
  return process.env.PIPER_MODEL_EN || null;
}
function piperAvailable(language) {
  const bin = process.env.PIPER_BIN || 'piper';
  const model = piperModel(language);
  return Boolean(model && fs.existsSync(model));
}
async function synthesizePiper(text, language, outPath) {
  const bin = process.env.PIPER_BIN || 'piper';
  const model = piperModel(language);
  const speech = language === 'ur' ? (URDU_SCRIPT[text] || text) : text;
  await new Promise((resolve, reject) => {
    const child = spawn(bin, ['-m', model, '-f', outPath], { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error('piper failed: ' + err.slice(-300))));
    child.stdin.end(speech + '\n');
  });
  return outPath;
}
function ttsProvidersAvailable() {
  return {
    elevenlabs: Boolean(process.env.ELEVENLABS_API_KEY),
    'google-tts': Boolean(process.env.GOOGLE_TTS_API_KEY),
    'piper-local': piperAvailable('ur'),
  };
}

function ttsProviderAvailable() {
  if (process.env.ELEVENLABS_API_KEY) return 'elevenlabs';
  if (process.env.GOOGLE_TTS_API_KEY) return 'google-tts';
  return null;
}

async function synthesizeElevenLabs(text, voiceId, outPath) {
  const res = await axios.post(
    `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`,
    {
      text,
      model_id: 'eleven_multilingual_v2',
      voice_settings: { stability: 0.5, similarity_boost: 0.75 },
    },
    {
      headers: {
        'xi-api-key': process.env.ELEVENLABS_API_KEY,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      responseType: 'arraybuffer',
      timeout: 60000,
    }
  );
  await fs.promises.writeFile(outPath, res.data);
  return outPath;
}

async function synthesizeGoogleTts(text, language, voice, outPath) {
  const res = await axios.post(
    'https://texttospeech.googleapis.com/v1/text:synthesize',
    {
      input: { text },
      voice: {
        languageCode: TTS_LANG[language] || 'en-US',
        name: voice.voiceId,
        ssmlGender: 'MALE',
      },
      audioConfig: {
        audioEncoding: 'MP3',
        speakingRate: 1.0,
        pitch: typeof voice.pitch === 'number' ? voice.pitch : 0,
      },
    },
    { params: { key: process.env.GOOGLE_TTS_API_KEY }, timeout: 60000 }
  );
  const b64 = res.data && res.data.audioContent;
  if (!b64) throw new Error('Google TTS returned no audioContent');
  await fs.promises.writeFile(outPath, Buffer.from(b64, 'base64'));
  return outPath;
}

function voiceKey(voice) {
  return `${voice.provider}:${voice.voiceId}:${typeof voice.pitch === 'number' ? voice.pitch : 0}`;
}

/**
 * Build one timed voice track per voice for a project.
 * @param {Object} opts
 * @param {Array<{text:string,startSec:number,endSec:number,role:'narration'|'dialogue',character:string,voice:{provider:string,voiceId:string,pitch?:number}}>} opts.segments
 * @param {'ur'|'hi'|'en'} opts.language
 * @param {string} opts.outDir   where the tracks + script are written
 * @param {string} opts.tmpDir   scratch dir
 * @returns {Promise<{status:'complete'|'script-only',voiceTracks:Array<{path:string,voice:Object,character:string,role:string}>,scriptPath:string,providers:Object,segments:Array,note?:string}>}
 */
async function generateVoiceover({ segments, language, outDir, tmpDir }) {
  await fs.promises.mkdir(outDir, { recursive: true });
  await fs.promises.mkdir(tmpDir, { recursive: true });

  const scriptPath = path.join(outDir, 'voiceover-script.json');
  const script = {
    language,
    languageCode: TTS_LANG[language] || 'en-US',
    generatedAt: new Date().toISOString(),
    segments: segments.map((s) => ({
      text: s.text,
      startSec: s.startSec,
      endSec: s.endSec,
      role: s.role || 'narration',
      character: s.character || 'Narrator',
      voice: s.voice || null,
    })),
  };
  await fs.promises.writeFile(scriptPath, JSON.stringify(script, null, 2), 'utf8');

  const available = ttsProvidersAvailable();
  const usePiper = piperAvailable(language);
  const needed = [...new Set(segments.map((s) => (s.voice && s.voice.provider) || null))];
  const missing = usePiper ? [] : needed.filter((p) => p && !available[p]);
  if (missing.length) {
    return {
      status: 'script-only',
      voiceTracks: [],
      scriptPath,
      providers: available,
      segments: script.segments,
      note:
        `No key for TTS provider(s): ${missing.join(', ')}. ` +
        'Full script + timings + voice assignments written to voiceover-script.json — no audio was faked. ' +
        'Set ELEVENLABS_API_KEY (ElevenLabs) or GOOGLE_TTS_API_KEY (Google Cloud TTS) in .env to get real voice-over, ' +
        'or record these lines and place one MP3 per voice in the project folder.',
    };
  }

  const totalDuration = Math.max(...segments.map((s) => s.endSec), 0);

  // Group segments by voice — one timed track per voice.
  const groups = new Map();
  for (const seg of segments) {
    const key = voiceKey(seg.voice);
    if (!groups.has(key)) {
      groups.set(key, { voice: seg.voice, character: seg.character, role: seg.role, segments: [] });
    }
    groups.get(key).segments.push(seg);
  }

  const voiceTracks = [];
  let gi = 0;
  for (const [, group] of groups) {
    const args = ['-y'];
    const delays = [];
    let si = 0;
    for (const seg of group.segments) {
      const segPath = path.join(tmpDir, `vo_g${gi}_s${si}.${usePiper ? 'wav' : 'mp3'}`);
      if (usePiper) {
        await synthesizePiper(seg.text, language, segPath);
      } else if (group.voice.provider === 'elevenlabs') {
        await synthesizeElevenLabs(seg.text, group.voice.voiceId, segPath);
      } else {
        await synthesizeGoogleTts(seg.text, language, group.voice, segPath);
      }
      args.push('-i', segPath);
      delays.push(`[${si}:a]adelay=${Math.round(seg.startSec * 1000)}:all=1[vo${si}]`);
      si++;
    }
    const mixed =
      delays.join(';') +
      ';' +
      delays.map((_, i) => `[vo${i}]`).join('') +
      `amix=inputs=${group.segments.length}:duration=longest:dropout_transition=0[aout]`;
    const safeName = (group.character || 'voice').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const trackPath = path.join(outDir, `voice-${safeName}.mp3`);
    args.push(
      '-filter_complex', mixed,
      '-map', '[aout]',
      '-t', String(totalDuration),
      '-c:a', 'libmp3lame', '-q:a', '3',
      trackPath
    );
    await runFfmpeg(args);
    voiceTracks.push({
      path: trackPath,
      voice: group.voice,
      character: group.character,
      role: group.role,
    });
    gi++;
  }

  return {
    status: 'complete',
    voiceTracks,
    scriptPath,
    providers: available,
    segments: script.segments,
  };
}

module.exports = {
  generateVoiceover,
  ttsProviderAvailable,
  ttsProvidersAvailable,
  TTS_LANG,
  DEFAULT_VOICES,
};
