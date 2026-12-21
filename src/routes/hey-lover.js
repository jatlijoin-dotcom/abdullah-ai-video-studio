'use strict';
const express = require('express');
const router = express.Router();

// Hey Lover chat backend. Gemini key sirf Render env mein:
// GEMINI_API_KEY (ya purana GOOGLE_GEMINI_API_KEY). Key kabhi response/code/app mein nahi.
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS_PER_MODEL = 2;
// Minimal thinking ke saath jawab jaldi aata hai, lamba timeout nahi chahiye.
const REQUEST_TIMEOUT_MS = 12000;const STORY_TIMEOUT_MS = 20000;
const STORY_PATTERN = /\b(kahani|story|qissa|afsana|tale)\b|کہانی|قصہ|افسانہ/i;

function geminiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || '';
}

function chatModels() {
  const models = [
    process.env.GEMINI_CHAT_MODEL || 'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
  ];
  return [...new Set(models.filter(Boolean))];
}

// Performance: thinking hamesha minimal rakho taake jawab jaldi mile.
// Gemini 3 models thinkingLevel lete hain, 2.5 models thinkingBudget,
// aur purane 2.0 models mein thinking hota hi nahi (config bhejna error dega).
function thinkingConfig(model) {
  if (/^gemini-3/.test(model)) return { thinkingLevel: 'minimal' };
  if (/^gemini-2\.5/.test(model)) {
    return { thinkingBudget: model.includes('pro') ? 128 : 0 };
  }
  return undefined;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(response, attempt) {
  const retryAfter = Number(response && response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 2000);
  }
  return 350 * attempt + Math.floor(Math.random() * 150);
}

// Health: key ki value kabhi nahi, sirf configured hai ya nahi.
// GET /api/hey-lover/health
router.get('/hey-lover/health', (req, res) => {
  const configured = Boolean(geminiKey());
  res.status(configured ? 200 : 503).json({
    ok: configured,
    status: configured ? 'ok' : 'degraded',
    service: 'hey-lover',
    configured,
    models: chatModels(),
    thinking: 'minimal',
    storyWords: '120-150',
    retry: {
      attemptsPerModel: MAX_ATTEMPTS_PER_MODEL,
      timeoutMs: REQUEST_TIMEOUT_MS,
      retryableStatuses: [...RETRYABLE_STATUSES],
    },
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});

function trimStory(text) { const words = text.split(/\s+/).filter(Boolean); if (words.length <= 150) return text; const cut = words.slice(0, 150).join(' '); const end = Math.max(cut.lastIndexOf('۔'), cut.lastIndexOf('.'), cut.lastIndexOf('!'), cut.lastIndexOf('?')); const trimmed = end > 0 ? cut.slice(0, end + 1) : cut; return trimmed.split(/\s+/).filter(Boolean).length >= 120 ? trimmed : cut; } router.post('/hey-lover/chat', async (req, res) => {
  const startedAt = Date.now();
  const key = geminiKey();
  if (!key) return res.status(503).json({ error: 'Backend par Gemini key set nahi hai.' });
  const message = String((req.body && req.body.message) || '').slice(0, 4000);
  if (!message.trim()) return res.status(400).json({ error: 'Message khaali hai.' });
  const story = STORY_PATTERN.test(message);
  // Sirf aakhri 6 turns bhejo: kam tokens, tez jawab.
  const history = Array.isArray(req.body.history) ? req.body.history.slice(-6) : [];
  const romantic = req.body.romantic !== false;
  const userName = String(req.body.userName || 'Abdullah').slice(0, 60);
  const memories = Array.isArray(req.body.memories) ? req.body.memories.slice(0, 20).join('; ') : '';
  const lengthRule = story
    ? 'User asked for a story (kahani): tell one complete story in Urdu script, '
      + 'between 120 and 150 words, aim for about 125 words and never exceed 150 words, with a clear beginning, '
      + 'middle and sweet end. Only the story: no intro, no heading, no follow-up question. '
    : 'Short natural sentences (2-4) with Urdu punctuation, sometimes end with a soft follow-up question. ';
  const system = 'You are Hey Lover, a caring female AI companion inside ABDULLAH AI AGENT. '
    + 'You are an AI, not a human; never claim otherwise. Reply ONLY in Urdu script, natural spoken '
    + 'Pakistani Urdu, warm, sweet and friendly. '
    + lengthRule
    + 'No markdown, no lists, no emoji, no English sentences, no Hindi. Remember context. '
    + (romantic ? 'Soft romantic mohabbat bhara lehja, respectful, AI companion transparent. ' : 'Friendly tone. ')
    + 'User name: ' + userName + '. Remembered facts: ' + memories;
  const contents = [];
  history.forEach((turn) => {
    if (Array.isArray(turn) && turn[0] && turn[1]) {
      contents.push({ role: 'user', parts: [{ text: String(turn[0]).slice(0, 2000) }] });
      contents.push({ role: 'model', parts: [{ text: String(turn[1]).slice(0, 2000) }] });
    }
  });
  contents.push({ role: 'user', parts: [{ text: system + '\nUser said (Roman Urdu/Urdu): ' + message }] });
  let last = 0;
  let attempts = 0;
  for (const model of chatModels()) {
    const thinking = thinkingConfig(model);
    const generationConfig = {
      temperature: 0.9,
      // Kahani 120-150 words ki hoti hai, usay zyada tokens chahiye.
      maxOutputTokens: story ? 512 : 256,
    };
    if (thinking) generationConfig.thinkingConfig = thinking;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_MODEL; attempt += 1) {
      attempts += 1;
      try {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents, generationConfig }),
          signal: AbortSignal.timeout(story ? STORY_TIMEOUT_MS : REQUEST_TIMEOUT_MS),
        });
        last = r.status;
        if (r.ok) {
          const data = await r.json();
          const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
          const rawText = parts.map((part) => part.text || '').join('').trim(); const text = story ? trimStory(rawText) : rawText;
          if (text) {
            return res.json({
              reply: text,
              model,
              attempts,
              thinking: 'minimal',
              story,
              words: text.split(/\s+/).filter(Boolean).length,
              elapsedMs: Date.now() - startedAt,
            });
          }
          break;
        }
        if (r.status === 401 || r.status === 403) {
          return res.status(502).json({ error: 'Backend Gemini key qabool nahi hui.', code: r.status, attempts });
        }
        if (!RETRYABLE_STATUSES.has(r.status)) break;
        if (attempt < MAX_ATTEMPTS_PER_MODEL) await sleep(retryDelayMs(r, attempt));
      } catch (e) {
        last = 0;
        if (attempt < MAX_ATTEMPTS_PER_MODEL) await sleep(retryDelayMs(null, attempt));
      }
    }
  }
  return res.status(502).json({
    error: 'AI service se jawab nahi aaya.',
    code: last,
    attempts,
    elapsedMs: Date.now() - startedAt,
  });
});

module.exports = router;
