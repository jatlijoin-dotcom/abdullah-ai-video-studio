'use strict';
const express = require('express');
const router = express.Router();

// Hey Lover chat backend. Gemini key sirf Render env mein:
// GEMINI_API_KEY (ya purana GOOGLE_GEMINI_API_KEY). Key kabhi response/code/app mein nahi.
router.post('/hey-lover/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || '';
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
  const models = [process.env.GEMINI_CHAT_MODEL || 'gemini-2.0-flash', 'gemini-2.0-flash-lite'];
  let last = 0;
  for (const model of models) {
    try {
      const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ contents, generationConfig: { temperature: 0.9, maxOutputTokens: 320 } }),
        signal: AbortSignal.timeout(45000),
      });
      last = r.status;
      if (r.ok) {
        const data = await r.json();
        const text = (((data.candidates || [])[0] || {}).content || {}).parts?.[0]?.text?.trim();
        if (text) return res.json({ reply: text });
      } else if (r.status === 400 || r.status === 401 || r.status === 403) {
        return res.status(502).json({ error: 'Backend Gemini key qabool nahi hui.' });
      }
    } catch (e) { last = 0; }
  }
  return res.status(502).json({ error: 'AI service se jawab nahi aaya.', code: last });
});
module.exports = router;
