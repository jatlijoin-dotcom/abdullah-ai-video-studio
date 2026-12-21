'use strict';
const express = require('express');
const router = express.Router();

// Hey Lover chat backend. Gemini key sirf Render env mein:
// GEMINI_API_KEY (ya purana GOOGLE_GEMINI_API_KEY). Key kabhi response/code/app mein nahi.

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS_PER_MODEL = 2;
const REQUEST_TIMEOUT_MS = 30000;

function geminiKey() {
  return process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || '';
}

function chatModels() {
  const models = [
    process.env.GEMINI_CHAT_MODEL || 'gemini-2.0-flash',
    'gemini-2.0-flash-lite',
  ];
  return [...new Set(models.filter(Boolean))];
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(response, attempt) {
  const retryAfter = Number(response && response.headers.get('retry-after'));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    return Math.min(retryAfter * 1000, 4000);
  }
  return 700 * attempt + Math.floor(Math.random() * 300);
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
    retry: {
      attemptsPerModel: MAX_ATTEMPTS_PER_MODEL,
      timeoutMs: REQUEST_TIMEOUT_MS,
      retryableStatuses: [...RETRYABLE_STATUSES],
    },
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});

router.post('/hey-lover/chat', async (req, res) => {
  const key = geminiKey();
  if (!key) return res.status(503).json({ error: 'Backend par Gemini key set nahi hai.' });
  const message = String((req.body && req.body.message) || '').slice(0, 4000);
  if (!message.trim()) return res.status(400).json({ error: 'Message khaali hai.' });
  const history = Array.isArray(req.body.history) ? req.body.history.slice(-12) : [];
  const romantic = req.body.romantic !== false;
  const userName = String(req.body.userName || 'Abdullah').slice(0, 60);
  const memories = Array.isArray(req.body.memories) ? req.body.memories.slice(0, 20).join('; ') : '';
  const system = 'You are Hey Lover, a caring female AI companion inside ABDULLAH AI AGENT. '
    + 'You are an AI, not a human; never claim otherwise. Reply ONLY in Urdu script, natural spoken '
    + 'Pakistani Urdu, warm, sweet and friendly. Short natural sentences (2-4) with Urdu punctuation, '
    + 'no markdown, no lists, no emoji, no English sentences, no Hindi. Remember context, sometimes '
    + 'end with a soft follow-up question. '
    + (romantic ? 'Soft romantic mohabbat bhara lehja, respectful, AI companion transparent. ' : 'Friendly tone. ')
    + 'User name: ' + userName + '. Remembered facts: ' + memories;
  const contents = [];
  for (const turn of history) {
    if (Array.isArray(turn) && turn[0] && turn[1]) {
      contents.push({ role: 'user', parts: [{ text: String(turn[0]).slice(0, 2000) }] });
      contents.push({ role: 'model', parts: [{ text: String(turn[1]).slice(0, 2000) }] });
    }
  }
  contents.push({ role: 'user', parts: [{ text: system + '\nUser said (Roman Urdu/Urdu): ' + message }] });

  let last = 0;
  let attempts = 0;
  for (const model of chatModels()) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS_PER_MODEL; attempt++) {
      attempts++;
      try {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents, generationConfig: { temperature: 0.9, maxOutputTokens: 320 } }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        last = r.status;
        if (r.ok) {
          const data = await r.json();
          const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
          const text = parts.map((part) => part.text || '').join('').trim();
          if (text) return res.json({ reply: text, model, attempts });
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
  return res.status(502).json({ error: 'AI service se jawab nahi aaya.', code: last, attempts });
});

module.exports = router;
