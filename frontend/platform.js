'use strict';
/* platform.js — Account, Story, Image, Voice, Thumbnail, Editor, Plans,
   Admin, Help pages. Existing app.js ke tabs ke saath chalta hai. */
(function () {
  const main = document.getElementById('main');
  const tabbar = document.querySelector('.tabbar');
  if (!main || !tabbar) return;
  const esc2 = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  async function api2(path, opts = {}) {
    const r = await fetch(path, { credentials: 'same-origin', headers: opts.isForm ? {} : { 'Content-Type': 'application/json' }, ...opts });
    const d = await r.json().catch(() => null);
    if (!r.ok) throw new Error((d && d.error) || ('HTTP ' + r.status));
    return d;
  }
  const pages = {
    account: ['Account', `
      <div id="acctBox" class="card">Load ho raha hai…</div>
      <div class="card"><h2>Login / Signup</h2>
        <label class="field"><span class="label">Naam (signup)</span><input id="acName" class="input"></label>
        <label class="field"><span class="label">Email</span><input id="acEmail" class="input" type="email"></label>
        <label class="field"><span class="label">Password</span><input id="acPass" class="input" type="password"></label>
        <div class="actions"><button class="btn btn-primary" id="acLogin">Login</button>
        <button class="btn btn-secondary" id="acRegister">Signup (free credits)</button>
        <button class="btn btn-secondary" id="acForgot">Forgot password</button>
        <button class="btn btn-secondary" id="acLogout">Logout</button></div>
        <div id="acMsg" class="muted"></div></div>`],
    story: ['Story', `
      <label class="field"><span class="label">Kahani ka idea</span>
      <textarea id="stPrompt" class="input" rows="3" placeholder="Abdullah Kaaba ke paas gumshuda bachay ko dhoondta hai"></textarea></label>
      <div class="grid2">
        <label class="field"><span class="label">Category</span><select id="stCat" class="input">
          <option>Islamic Adventure</option><option>Moral</option><option>Horror</option><option>Historical</option>
          <option>Children</option><option>Mystery</option><option>Action</option><option>Emotional</option><option>Educational</option></select></label>
        <label class="field"><span class="label">Duration</span><select id="stDur" class="input">
          <option value="8">8s</option><option value="30">30s</option><option value="60" selected>60s</option></select></label>
      </div>
      <div class="actions"><button class="btn btn-primary" id="stGo">Story + Scenes banayein</button></div>
      <div id="stOut" class="list"></div>`],
    image: ['Image', `
      <label class="field"><span class="label">Image prompt</span>
      <textarea id="imPrompt" class="input" rows="2" placeholder="3D cartoon ladka jungle mein billi ke saath"></textarea></label>
      <div class="grid2">
        <label class="field"><span class="label">Style</span><select id="imStyle" class="input">
          <option value="cartoon">3D Cartoon</option><option value="realistic">Realistic</option><option value="cinematic">Cinematic</option></select></label>
        <label class="field"><span class="label">Aspect</span><select id="imAspect" class="input">
          <option>9:16</option><option>16:9</option><option>1:1</option></select></label></div>
      <div class="actions"><button class="btn btn-primary" id="imGo">AI Image banayein (1 credit)</button></div>
      <div id="imOut" class="list"></div>`],
    voice: ['Voice', `
      <label class="field"><span class="label">Urdu text</span>
      <textarea id="voText" class="input" rows="3" placeholder="السلام علیکم، آج کی کہانی شروع کرتے ہیں"></textarea></label>
      <div class="actions"><button class="btn btn-primary" id="voGo">Urdu Voice banayein (1 credit)</button></div>
      <div id="voOut" class="list"></div>
      <p class="muted">Piper local Urdu voice. Server par model na ho to saaf error milega — fake voice nahi.</p>`],
    thumbnail: ['Thumbnail', `
      <label class="field"><span class="label">Scene prompt</span>
      <textarea id="thPrompt" class="input" rows="2" placeholder="Abdullah Kaaba ke samne dua kar raha hai, emotional"></textarea></label>
      <label class="field"><span class="label">Bara title</span><input id="thTitle" class="input" placeholder="MAA KI DUA!"></label>
      <label class="field"><span class="label">Format</span><select id="thAspect" class="input">
        <option value="9:16">Shorts 9:16</option><option value="16:9">YouTube 16:9</option></select></label>
      <div class="actions"><button class="btn btn-primary" id="thGo">Thumbnail banayein (1 credit)</button></div>
      <div id="thOut" class="list"></div>`],
    editor: ['Editor', `
      <label class="field"><span class="label">Video upload</span>
      <input type="file" id="edFile" accept="video/*"></label>
      <div class="grid2">
        <label class="field"><span class="label">Start (second)</span><input id="edStart" class="input" type="number" value="0"></label>
        <label class="field"><span class="label">Duration (second)</span><input id="edDur" class="input" type="number" value="30"></label>
        <label class="field"><span class="label">Aspect</span><select id="edAspect" class="input">
          <option>9:16</option><option>16:9</option><option>1:1</option></select></label>
        <label class="field"><span class="label">Text overlay (optional)</span><input id="edText" class="input"></label></div>
      <div class="actions"><button class="btn btn-primary" id="edGo">Export MP4 (1 credit)</button></div>
      <div id="edOut" class="list"></div>`],
    plans: ['Plans', `<div id="plansBox" class="list">Load ho raha hai…</div>
      <p class="muted">Beta mode: payment manual hai, fake payment success kabhi nahi dikhaya jata.
      Paid AI provider hamesha aap ki approval se chalta hai.</p>`],
    admin: ['Admin', `<div id="adminBox" class="list">Super Admin login chahiye.</div>`],
    help: ['Help', `
      <div class="card"><h2>Help Center</h2><p>Create tab mein kahani likhein, qeemat dekhein, video banayein.
      Free providers pehle chaltay hain; paid sirf approval se. Quota khatam ho to asal error dikhta hai.</p></div>
      <div class="card"><h2>Privacy Policy</h2><p>Aap ka data (projects, characters, files) sirf aap ke account ke liye hai.
      API keys server par rehti hain, frontend mein kabhi nahi. Passwords hashed save hotay hain.</p></div>
      <div class="card"><h2>Terms of Service</h2><p>Beta service hai. Free quota providers ki limits par munhasir hai.
      Ghalat istemal par account block ho sakta hai. Paid generation sirf aap ki approval ke baad hoti hai.</p></div>`],
  };
  for (const [name, [label, html]] of Object.entries(pages)) {
    const sec = document.createElement('section');
    sec.id = 'tab-' + name; sec.className = 'panel'; sec.setAttribute('aria-label', label);
    sec.innerHTML = `<h1>${label}</h1>` + html;
    main.appendChild(sec);
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'tab-btn'; btn.dataset.tab = name; btn.textContent = label;
    btn.addEventListener('click', () => { showTab(name); loaders[name] && loaders[name](); });
    tabbar.appendChild(btn);
  }
  const $id = (i) => document.getElementById(i);
  const busy = (el, msg) => { el.innerHTML = `<div class="card">${esc2(msg)}</div>`; };
  const fail = (el, e) => { el.innerHTML = `<div class="error">${esc2(e.message)}</div>`; };
  const assetHtml = (a, media) => `<div class="card">${media || ''}
    <p><a class="btn btn-primary" href="${a.downloadUrl}" download>Download</a></p></div>`;

  const loaders = {
    async account() {
      try {
        const { user } = await api2('/api/auth/me');
        $id('acctBox').innerHTML = user
          ? `<h2>${esc2(user.name || user.email)}</h2><p>Email: ${esc2(user.email)}<br>Role: ${esc2(user.role)}<br><strong>Credits: ${user.credits}</strong></p>`
          : 'Login nahi hain. Neeche login ya signup karein — signup par free credits miltay hain. Pehla account Super Admin banta hai.';
      } catch (e) { fail($id('acctBox'), e); }
    },
    async plans() {
      try {
        const d = await api2('/api/plans');
        $id('plansBox').innerHTML = d.plans.map((p) =>
          `<div class="card"><h2>${esc2(p.name)}</h2><p>PKR ${p.pricePkr} — ${p.credits} credits<br>${esc2(p.note)}</p></div>`).join('') +
          `<div class="card"><h2>Credit costs</h2><p>${Object.entries(d.costs).map(([k, v]) => `${k}: ${v}`).join(' · ')}</p></div>`;
      } catch (e) { fail($id('plansBox'), e); }
    },
    async admin() {
      try {
        const s = await api2('/api/admin/stats');
        const { users } = await api2('/api/admin/users');
        $id('adminBox').innerHTML =
          `<div class="card"><h2>Stats</h2><p>Users ${s.users} · Projects ${s.projects} · Jobs ${s.jobs} · Failed ${s.failedJobs} · Assets ${s.assets} · Credits outstanding ${s.creditsOutstanding}</p>
           <label class="toggle"><input type="checkbox" id="adReg" ${s.registrationOpen ? 'checked' : ''}><span>Registration open</span></label>
           <label class="field"><span class="label">Signup credits</span><input id="adCredits" class="input" type="number" value="${s.signupCredits}"></label>
           <div class="actions"><button class="btn btn-primary" id="adSave">Save settings</button></div></div>` +
          users.map((u) => `<div class="card"><strong>${esc2(u.email)}</strong> (${esc2(u.role)}) — credits ${u.credits}${u.blocked ? ' · BLOCKED' : ''}
            <div class="actions">
            <button class="btn btn-secondary" data-block="${u.id}" data-v="${u.blocked ? 0 : 1}">${u.blocked ? 'Unblock' : 'Block'}</button>
            <button class="btn btn-secondary" data-cred="${u.id}">+50 credits</button></div></div>`).join('');
        $id('adSave').onclick = async () => {
          await api2('/api/admin/settings', { method: 'POST', body: JSON.stringify({ registrationOpen: $id('adReg').checked, signupCredits: Number($id('adCredits').value) }) });
          loaders.admin();
        };
        document.querySelectorAll('[data-block]').forEach((b) => b.onclick = async () => {
          await api2(`/api/admin/users/${b.dataset.block}/block`, { method: 'POST', body: JSON.stringify({ blocked: b.dataset.v === '1' }) }); loaders.admin();
        });
        document.querySelectorAll('[data-cred]').forEach((b) => b.onclick = async () => {
          await api2(`/api/admin/users/${b.dataset.cred}/credits`, { method: 'POST', body: JSON.stringify({ delta: 50 }) }); loaders.admin();
        });
      } catch (e) { $id('adminBox').innerHTML = `<div class="card">${esc2(e.message)}</div>`; }
    },
  };

  const auth = async (path, extra) => {
    try {
      const d = await api2(path, { method: 'POST', body: JSON.stringify({
        email: $id('acEmail').value, password: $id('acPass').value, name: $id('acName').value, ...extra }) });
      $id('acMsg').textContent = d.user ? `Welcome ${d.user.email} — credits ${d.user.credits}` : (d.message || 'Ho gaya.');
      loaders.account();
    } catch (e) { $id('acMsg').textContent = e.message; }
  };
  $id('acLogin').onclick = () => auth('/api/auth/login');
  $id('acRegister').onclick = () => auth('/api/auth/register');
  $id('acForgot').onclick = () => auth('/api/auth/forgot');
  $id('acLogout').onclick = async () => { await api2('/api/auth/logout', { method: 'POST', body: '{}' }); loaders.account(); };

  $id('stGo').onclick = async () => {
    busy($id('stOut'), 'Story ban rahi hai…');
    try {
      const d = await api2('/api/tools/story', { method: 'POST', body: JSON.stringify({
        prompt: $id('stPrompt').value, category: $id('stCat').value, durationSeconds: Number($id('stDur').value) }) });
      $id('stOut').innerHTML = `<div class="card"><h2>${esc2(d.story.title)}</h2><p>${esc2(d.story.logline)}</p></div>` +
        d.story.scenes.map((s, i) => `<div class="card"><strong>Scene ${i + 1}</strong> (${s.startSec}–${s.endSec}s)<br>
          ${esc2(s.action)}<br><em>${esc2(s.narration)}</em><br><small>${esc2(s.videoPrompt)}</small></div>`).join('');
    } catch (e) { fail($id('stOut'), e); }
  };
  $id('imGo').onclick = async () => {
    busy($id('imOut'), 'AI image ban rahi hai (45s tak lag sakta hai)…');
    try {
      const d = await api2('/api/tools/image', { method: 'POST', body: JSON.stringify({
        prompt: $id('imPrompt').value, style: $id('imStyle').value, aspect: $id('imAspect').value }) });
      $id('imOut').innerHTML = assetHtml(d.asset, `<img class="preview" src="${d.asset.downloadUrl}" alt="AI image">`);
    } catch (e) { fail($id('imOut'), e); }
  };
  $id('thGo').onclick = async () => {
    busy($id('thOut'), 'Thumbnail ban raha hai…');
    try {
      const d = await api2('/api/tools/thumbnail', { method: 'POST', body: JSON.stringify({
        prompt: $id('thPrompt').value, title: $id('thTitle').value, aspect: $id('thAspect').value }) });
      $id('thOut').innerHTML = assetHtml(d.asset, `<img class="preview" src="${d.asset.downloadUrl}" alt="Thumbnail">`);
    } catch (e) { fail($id('thOut'), e); }
  };
  $id('voGo').onclick = async () => {
    busy($id('voOut'), 'Voice ban rahi hai…');
    try {
      const d = await api2('/api/tools/voice', { method: 'POST', body: JSON.stringify({ text: $id('voText').value }) });
      $id('voOut').innerHTML = assetHtml(d.asset, `<audio controls src="${d.asset.downloadUrl}"></audio>`);
    } catch (e) { fail($id('voOut'), e); }
  };
  $id('edGo').onclick = async () => {
    const f = $id('edFile').files[0];
    if (!f) return fail($id('edOut'), new Error('Video file chunein.'));
    busy($id('edOut'), 'Export ho raha hai…');
    const fd = new FormData();
    fd.append('video', f); fd.append('start', $id('edStart').value);
    fd.append('duration', $id('edDur').value); fd.append('aspect', $id('edAspect').value);
    fd.append('text', $id('edText').value);
    try {
      const d = await api2('/api/tools/editor', { method: 'POST', body: fd, isForm: true });
      $id('edOut').innerHTML = assetHtml(d.asset, `<video controls playsinline style="max-width:100%" src="${d.asset.downloadUrl}"></video>`);
    } catch (e) { fail($id('edOut'), e); }
  };
})();
