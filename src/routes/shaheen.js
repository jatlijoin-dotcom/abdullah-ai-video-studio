'use strict';
const express = require('express');
const router = express.Router();

// SHAHEEN AI AGENT dedicated chat backend (v9, 30 Dec 2026).
// Pehle app Hey Lover endpoint istemal karti thi: us ka system prompt
// "caring female companion, soft romantic lehja" tha aur app romantic:false
// bhi nahi bhejti thi — is liye agents ka persona leak hota tha aur jawab
// generic/romantic aata tha. History format bhi mismatch tha.
// Yeh endpoint: asal systemInstruction (agent specialist prompt), history
// [[user, model]] pairs, professional tone, key sirf Render env mein.

const RETRYABLE = [408, 429, 500, 502, 503, 504];
const startedAt = Date.now();

function models() {
  const primary = process.env.GEMINI_CHAT_MODEL || 'gemini-3.5-flash-lite';
  return [...new Set([primary, 'gemini-2.0-flash-lite'])];
}

router.get('/shaheen/health', (req, res) => {
  const configured = !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY);
  res.status(configured ? 200 : 503).json({
    ok: configured,
    status: configured ? 'ok' : 'degraded',
    service: 'shaheen',
    configured,
    models: models(),
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
  });
});

function thinkingFor(model) {
  if (/^gemini-3/.test(model)) return { thinkingLevel: 'minimal' };
  if (/^gemini-2\.5/.test(model)) return { thinkingBudget: 0 };
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

router.post('/shaheen/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || '';
  if (!key) return res.status(503).json({ error: 'Backend par Gemini key set nahi hai.' });
  const message = String((req.body && req.body.message) || '').slice(0, 4000);
  if (!message.trim()) return res.status(400).json({ error: 'Message khaali hai.' });
  const agent = String(req.body.agent || 'AI Manager').slice(0, 80);
  const systemIn = String(req.body.system || '').slice(0, 6000);
  const context = String(req.body.context || '').slice(0, 4000);
  const history = Array.isArray(req.body.history) ? req.body.history.slice(-6) : [];
  const system = 'You are ' + agent + ' in SHAHEEN AI AGENT, the professional AI production '
    + 'team for the YouTube channel Abdullah Ki Duniya. The user is Sir, the owner. '
    + 'You are NOT Hey Lover and NOT a romantic companion; never use romantic, soft or '
    + 'shayrana tone. Professional office tone only. Reply in Urdu script, natural '
    + 'Pakistani Urdu. Answer the actual question directly in the first sentence. '
    + 'Never say generic filler like "main hazir hoon", "jawab de raha hoon", '
    + '"main sun raha hoon" or "task in progress hai". '
    + 'The project data given below is the only truth: never invent files, views, '
    + 'subscribers or completed work; if something does not exist, say plainly it '
    + 'does not exist yet. '
    + systemIn
    + (context ? '\nAsal project data: ' + context : '');
  const contents = [];
  for (const turn of history) {
    if (Array.isArray(turn) && turn[0] && turn[1]) {
      contents.push({ role: 'user', parts: [{ text: String(turn[0]).slice(0, 800) }] });
      contents.push({ role: 'model', parts: [{ text: String(turn[1]).slice(0, 800) }] });
    }
  }
  contents.push({ role: 'user', parts: [{ text: message }] });

  let last = 0;
  let attempts = 0;
  for (const model of models()) {
    let useThinking = true;
    for (let attempt = 0; attempt < 2; attempt++) {
      attempts++;
      const generationConfig = { temperature: 0.7, maxOutputTokens: 700 };
      const thinking = useThinking ? thinkingFor(model) : null;
      if (thinking) generationConfig.thinkingConfig = thinking;
      try {
        const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: system }] },
            contents,
            generationConfig,
          }),
          signal: AbortSignal.timeout(25000),
        });
        last = r.status;
        if (r.ok) {
          const data = await r.json();
          const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
          const text = parts.map((p) => p.text || '').join('').trim();
          if (text) return res.json({ reply: text, model, attempts, service: 'shaheen' });
          break;
        }
        if (r.status === 400 && thinking) { useThinking = false; continue; }
        if (r.status === 401 || r.status === 403) {
          return res.status(502).json({ error: 'Backend Gemini key qabool nahi hui.' });
        }
        if (RETRYABLE.includes(r.status) && attempt === 0) {
          const retryAfter = Math.min(4000, (parseInt(r.headers.get('retry-after') || '0', 10) || 0) * 1000);
          await sleep(retryAfter || 600 + Math.random() * 600);
          continue;
        }
        break;
      } catch (e) {
        last = 0;
        if (attempt === 0) { await sleep(600); continue; }
      }
    }
  }
  return res.status(502).json({ error: 'AI service se jawab nahi aaya.', code: last });
});

module.exports = router;
