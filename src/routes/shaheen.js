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

// v10 speed: status sawal fast mode — chhota context/history/output, pehla
// token jaldi. Lamba creative kaam (script/SEO likhna) normal mode.
function isFast(req) {
  if (req.body && req.body.fast === true) return true;
  const m = String((req.body && req.body.message) || '');
  return m.length <= 160 && /(status|ready|complete|kahan tak|dikhao|batao|hai\?|hain\?|ہے|ہیں|اسٹیٹس|تیار)/i.test(m);
}
function trimReq(req) {
  const fast = isFast(req);
  return {
    fast,
    message: String(req.body.message || '').slice(0, fast ? 600 : 4000),
    agent: String(req.body.agent || 'AI Manager').slice(0, 80),
    systemIn: String(req.body.system || '').slice(0, fast ? 1200 : 3000),
    context: String(req.body.context || '').slice(0, fast ? 1000 : 2500),
    history: (Array.isArray(req.body.history) ? req.body.history.slice(fast ? -2 : -4) : []),
    maxTokens: fast ? 180 : 350,
    histChars: fast ? 300 : 500,
  };
}

router.post('/shaheen/chat', async (req, res) => {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || '';
  if (!key) return res.status(503).json({ error: 'Backend par Gemini key set nahi hai.' });
  const { fast, message, agent, systemIn, context, history, maxTokens, histChars } = trimReq(req);
  if (!message.trim()) return res.status(400).json({ error: 'Message khaali hai.' });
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
      contents.push({ role: 'user', parts: [{ text: String(turn[0]).slice(0, histChars) }] });
      contents.push({ role: 'model', parts: [{ text: String(turn[1]).slice(0, histChars) }] });
    }
  }
  contents.push({ role: 'user', parts: [{ text: message }] });

  let last = 0;
  let attempts = 0;
  for (const model of models()) {
    let useThinking = true;
    for (let attempt = 0; attempt < 1; attempt++) {
      attempts++;
      const generationConfig = { temperature: fast ? 0.3 : 0.7, maxOutputTokens: maxTokens };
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
          signal: AbortSignal.timeout(fast ? 12000 : 15000),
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

// v9.1 streaming: Gemini streamGenerateContent -> SSE. Pehla jumla jaldi
// phone par pohonchta hai, TTS wahi se bolna shuru kar deta hai.
router.post('/shaheen/chat-stream', async (req, res) => {
  const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_GEMINI_API_KEY || '';
  if (!key) return res.status(503).json({ error: 'Backend par Gemini key set nahi hai.' });
  const { fast, message, agent, systemIn, context, history, maxTokens, histChars } = trimReq(req);
  if (!message.trim()) return res.status(400).json({ error: 'Message khaali hai.' });
  const system = 'You are ' + agent + ' in SHAHEEN AI AGENT, professional AI production '
    + 'team for Abdullah Ki Duniya. User is Sir, the owner. NOT Hey Lover, no romantic '
    + 'tone. Professional office tone. Urdu script, natural Pakistani Urdu. Pehle jumlay '
    + 'mein seedha asal jawab. Generic filler bilkul nahi. Project data hi sach hai, '
    + 'invent na karo. Mukhtasar jawab: pehle 2-3 jumlay bolne ke liye, phir chhoti report. '
    + systemIn + (context ? '\nAsal project data: ' + context : '');
  const contents = [];
  for (const turn of history) {
    if (Array.isArray(turn) && turn[0] && turn[1]) {
      contents.push({ role: 'user', parts: [{ text: String(turn[0]).slice(0, histChars) }] });
      contents.push({ role: 'model', parts: [{ text: String(turn[1]).slice(0, histChars) }] });
    }
  }
  contents.push({ role: 'user', parts: [{ text: message }] });
  // v10: SSE headers + ping FORAN — client ko khamoshi nahi, proxy timeout nahi.
  // Upstream 18s mein pehla chunk na de to doosra model try.
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(': shaheen-stream-open\n\n');
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 5000);
  let sentAny = false; let usedModel = '';
  try {
    for (const model of models()) {
      if (sentAny) break;
      const generationConfig = { temperature: fast ? 0.3 : 0.6, maxOutputTokens: maxTokens };
      const thinking = thinkingFor(model);
      if (thinking) generationConfig.thinkingConfig = thinking;
      let upstream;
      try {
        upstream = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':streamGenerateContent?alt=sse', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig }),
          signal: AbortSignal.timeout(fast ? 18000 : 25000),
        });
      } catch (e) { continue; }
      if (!upstream.ok || !upstream.body) continue;
      usedModel = model;
      const reader = upstream.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let idx;
          while ((idx = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, idx).trim(); buf = buf.slice(idx + 1);
            if (!line.startsWith('data:')) continue;
            try {
              const data = JSON.parse(line.slice(5).trim());
              const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
              const text = parts.map((pp) => pp.text || '').join('');
              if (text) { sentAny = true; res.write('data: ' + JSON.stringify({ t: text }) + '\n\n'); }
            } catch (e) { /* adhoora chunk chhoro */ }
          }
        }
      } catch (e) { /* stream toota; chunk aa chuka ho to wahi kaafi */ }
    }
  } finally { clearInterval(ping); }
  if (!sentAny) res.write('data: ' + JSON.stringify({ error: 'AI service se jawab nahi aaya, dobara bolo Sir.' }) + '\n\n');
  res.write('data: ' + JSON.stringify({ done: true, model: usedModel, fast }) + '\n\n');
  res.end();
});

module.exports = router;
