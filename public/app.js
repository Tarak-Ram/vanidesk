/* VaniDesk dashboard — plain JS, no build step. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const api = async (path, opts = {}) => {
  const headers = { 'Content-Type': 'application/json', 'X-Demo-Pin': localStorage.getItem('pin') || '' };
  const res = await fetch('/api' + path, { headers, ...opts });
  if (res.status === 401) {
    const pin = window.prompt('Owner PIN');
    if (pin) {
      localStorage.setItem('pin', pin.trim());
      return api(path, opts);
    }
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.message || res.statusText);
  return body;
};
const toast = (msg) => {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.add('hidden'), 3000);
};
const fmtTime = (iso) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const inr = (n) => '₹' + Number(n || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
let STATUS = {};

/* ---------- tabs ---------- */
const loaders = {};
$$('nav button').forEach((b) =>
  b.addEventListener('click', () => {
    $$('nav button').forEach((x) => x.classList.toggle('active', x === b));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + b.dataset.tab));
    loaders[b.dataset.tab]?.();
  }),
);
$$('[data-refresh]').forEach((b) => b.addEventListener('click', () => loaders[b.closest('.tab').id.slice(4)]?.()));

/* ---------- status ---------- */
async function loadStatus() {
  try {
    STATUS = await api('/status');
    const biz = await api('/business');
    $('#bizName').textContent = biz.name;
    const badge = (on, label, optional) => `<span class="badge ${on ? 'on' : optional ? '' : 'off'}">${on ? '●' : '○'} ${label}</span>`;
    $('#status').innerHTML =
      badge(STATUS.gemini, STATUS.vertex ? 'Gemini on Vertex AI' : 'Gemini') +
      badge(STATUS.twilio, STATUS.phoneNumber ? 'Phone ' + STATUS.phoneNumber : 'Phone', true) +
      badge(STATUS.handoffPhone, 'Staff handoff', true);
  } catch (e) {
    $('#status').innerHTML = '<span class="badge off">Server offline</span>';
  }
  const fu = await api('/follow-ups').catch(() => []);
  const open = fu.filter((f) => !f.done).length;
  $('#fuCount').textContent = open;
  $('#fuCount').classList.toggle('hidden', !open);
}

/* ---------- live call (browser) ---------- */
const call = { ws: null, ctx: null, stream: null, node: null, playHead: 0, sources: new Set(), partial: {}, latency: [] };

$('#callBtn').addEventListener('click', () => (call.ws ? stopCall() : startCall()));
$('#typeForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('#typeInput').value.trim();
  if (!v || !call.ws) return;
  call.ws.send(JSON.stringify({ type: 'text', text: v }));
  addMsg('customer', v);
  $('#typeInput').value = '';
});

async function startCall() {
  $('#transcript').innerHTML = '';
  $('#handoffBanner').classList.add('hidden');
  call.latency = [];
  $('#latency').classList.add('hidden');
  setState('Connecting…');
  try {
    call.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
  } catch {
    setState('Microphone permission is needed');
    return;
  }
  call.ctx = new AudioContext();
  await call.ctx.audioWorklet.addModule('/mic-worklet.js');
  const src = call.ctx.createMediaStreamSource(call.stream);
  call.node = new AudioWorkletNode(call.ctx, 'mic-processor');
  src.connect(call.node);
  call.playHead = 0;

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws/browser`);
  ws.binaryType = 'arraybuffer';
  call.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ type: 'start' }));
  ws.onmessage = (ev) => (typeof ev.data === 'string' ? onEvent(JSON.parse(ev.data)) : playPcm(ev.data));
  ws.onclose = () => cleanup();
  call.node.port.onmessage = ({ data }) => {
    $('#meter span').style.width = Math.min(100, data.level * 300) + '%';
    if (ws.readyState === 1 && call.live) ws.send(data.pcm);
  };
  $('#callBtn').classList.add('live');
}

function stopCall() {
  if (call.ws?.readyState === WebSocket.OPEN) call.ws.send(JSON.stringify({ type: 'stop' }));
  setState('Call ended — summary is in Conversations');
  cleanup();
  setTimeout(loadStatus, 3000);
}

function cleanup() {
  const ws = call.ws;
  if (ws) {
    // Detach first: a finished call must not touch the next one.
    ws.onopen = ws.onmessage = ws.onclose = null;
    ws.close();
  }
  stopPlayback();
  call.stream?.getTracks().forEach((t) => t.stop());
  call.ctx?.close().catch(() => {});
  Object.assign(call, { ws: null, ctx: null, stream: null, node: null, live: false, partial: {} });
  $('#callBtn').classList.remove('live');
  $('#meter span').style.width = '0';
  $('#typeInput').disabled = $('#typeForm button').disabled = true;
  if (!/^(Call ended|Error)/.test($('#callState').textContent)) setState('Tap to call the front desk');
}

function onEvent(e) {
  switch (e.type) {
    case 'started':
      call.live = true;
      setState('Live — speak now');
      $('#typeInput').disabled = $('#typeForm button').disabled = false;
      break;
    case 'audio':
      break;
    case 'interrupted':
      // Barge-in: caller spoke over the agent → stop playback instantly.
      stopPlayback();
      finishPartial('agent', ' …');
      break;
    case 'transcript':
      appendPartial(e.role, e.text);
      break;
    case 'tool':
      finishPartial('customer');
      addMsg('tool', toolLine(e.name, e.args, e.titles), true);
      break;
    case 'handoff': {
      const b = $('#handoffBanner');
      b.innerHTML = `<b>Handoff to staff</b> (${esc(e.urgency || 'normal')}): ${esc(e.reason)}. A follow-up was created.`;
      b.classList.remove('hidden');
      loadStatus();
      break;
    }
    case 'latency':
      showLatency(e);
      break;
    case 'ended':
      setState('Call ended — summary is in Conversations');
      cleanup();
      setTimeout(loadStatus, 3000);
      break;
    case 'error':
      setState('Error: ' + e.message);
      cleanup();
      break;
  }
}

const average = (xs) => Math.round(xs.reduce((a, b) => a + b, 0) / xs.length);

/* Response time badge: green under 1 s, amber under 2 s, red above. */
function showLatency({ ms, afterTool }) {
  call.latency.push(ms);
  const el = $('#latencyLast');
  el.className = 'badge ' + (ms < 1000 ? 'on' : ms < 2000 ? 'warn' : 'off');
  el.textContent = `Response: ${ms} ms${afterTool ? ' (after a lookup)' : ''}`;
  $('#latencyAvg').textContent = `Avg this call: ${average(call.latency)} ms`;
  $('#latency').classList.remove('hidden');
}

function playPcm(buf) {
  if (!call.ctx) return;
  const pcm = new Int16Array(buf);
  const audio = call.ctx.createBuffer(1, pcm.length, 24000);
  const ch = audio.getChannelData(0);
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000;
  const src = call.ctx.createBufferSource();
  src.buffer = audio;
  src.connect(call.ctx.destination);
  const now = call.ctx.currentTime;
  call.playHead = Math.max(call.playHead, now + 0.05);
  src.start(call.playHead);
  call.playHead += audio.duration;
  call.sources.add(src);
  src.onended = () => call.sources.delete(src);
}

function stopPlayback() {
  call.sources.forEach((s) => {
    try { s.stop(); } catch {}
  });
  call.sources.clear();
  call.playHead = 0;
}

/* transcript rendering: streaming partials become one bubble per turn */
function appendPartial(role, text) {
  const other = role === 'agent' ? 'customer' : 'agent';
  finishPartial(other);
  if (!call.partial[role]) call.partial[role] = addMsg(role, '');
  const el = call.partial[role];
  el.textContent += text;
  scrollT();
}
function finishPartial(role, suffix = '') {
  const el = call.partial[role];
  if (el && suffix) el.textContent += suffix;
  call.partial[role] = null;
}
function addMsg(role, text, html = false) {
  const t = $('#transcript');
  $('.empty', t)?.remove();
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  el[html ? 'innerHTML' : 'textContent'] = text;
  t.appendChild(el);
  scrollT();
  return el;
}
const scrollT = () => ($('#transcript').scrollTop = 1e9);
const setState = (s) => ($('#callState').textContent = s);
const shortArgs = (a) => Object.entries(a || {}).map(([k, v]) => `${k}=${v}`).join(', ');
/* A tool line in a transcript. A knowledge lookup shows which entries the answer came from. */
const toolLine = (name, args, titles) => {
  if (name !== 'search_knowledge') return `<code>${esc(name)}</code> ${esc(shortArgs(args))}`;
  return titles?.length ? `📚 Grounded in: ${esc(titles.join(', '))}` : `📚 Nothing in the knowledge base for “${esc(args?.query)}”`;
};

/* ---------- bookings ---------- */
loaders.bookings = async () => {
  const list = await api('/bookings');
  $('#bookings').innerHTML = list.length
    ? list
        .map(
          (b) => `<div class="row"><div class="main">
            <div class="title">${esc(b.customerName)} · ${esc(b.service)}</div>
            <div class="sub">${esc(b.date)} at ${esc(b.time)} · ${esc(b.phone || 'no phone')} · via ${esc(b.source)}${b.language ? ' · ' + esc(b.language) : ''} · ${esc(b.id)}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            <span class="tag ${b.status}">${b.status}</span>
            ${STATUS.twilio && b.phone && b.status !== 'cancelled' ? `<button class="small ghost" data-remind="${b.id}">Call reminder</button>` : ''}
          </div></div>`,
        )
        .join('')
    : '<p class="empty">No bookings yet. Make a test call and book an appointment.</p>';
  $$('[data-remind]').forEach((btn) =>
    btn.addEventListener('click', async () => {
      try {
        await api('/calls/outbound', { method: 'POST', body: JSON.stringify({ bookingId: btn.dataset.remind }) });
        toast('Calling the customer now…');
      } catch (e) {
        toast(e.message);
      }
    }),
  );
};

/* ---------- conversations ---------- */
/* Sentiment dot and outcome label, when the summary has them. */
const mood = (s) =>
  (s?.sentiment ? `<span class="dot ${esc(s.sentiment)}" role="img" aria-label="${esc(s.sentiment)} sentiment" title="${esc(s.sentiment)} sentiment"></span>` : '') +
  (typeof s?.resolved === 'boolean' ? `<span class="tag ${s.resolved ? 'booked' : 'needs-staff'}">${s.resolved ? 'Resolved' : 'Needs staff'}</span>` : '');
loaders.conversations = async () => {
  const list = await api('/conversations');
  const icon = { browser: '🖥️', phone: '📞', whatsapp: '💬' };
  $('#conversations').innerHTML = list.length
    ? list
        .map(
          (c) => `<div class="row clickable" data-id="${c.id}"><div class="main">
            <div class="title">${icon[c.channel] || ''} ${esc(c.summary?.intent || c.channel)} ${c.direction === 'outbound' ? '· outbound' : ''}</div>
            <div class="sub">${fmtTime(c.startedAt)} · ${c.durationSec ? Math.round(c.durationSec) + 's' : c.endedAt ? '' : 'live'} · ${esc(c.summary?.summary || c.lastLine || '')}</div>
          </div><div class="tags">${mood(c.summary)}${c.handoff ? `<span class="tag ${c.handoff.urgency}">handoff</span>` : ''}</div></div>`,
        )
        .join('')
    : '<p class="empty">No conversations yet.</p>';
  $$('#conversations .row').forEach((r) => r.addEventListener('click', () => showConversation(r.dataset.id)));
};

async function showConversation(id) {
  $$('#conversations .row').forEach((r) => r.classList.toggle('selected', r.dataset.id === id));
  let c;
  try {
    c = await api('/conversations/' + id); // needs the PIN; api() asks for it and retries
  } catch (e) {
    $('#conversationDetail').innerHTML = '<p class="empty">Enter the owner PIN to read this conversation.</p>';
    return toast(e.message);
  }
  if (!c) return;
  const s = c.summary;
  $('#conversationDetail').innerHTML = `
    <h2>${esc(s?.intent || 'Conversation')}</h2>
    <dl class="kv">
      <dt>Channel</dt><dd>${esc(c.channel)} · ${esc(c.direction)}</dd>
      <dt>Customer</dt><dd>${esc(c.customerPhone || '—')}</dd>
      <dt>When</dt><dd>${fmtTime(c.startedAt)} · ${c.durationSec ?? '—'}s</dd>
      ${s ? `<dt>Summary</dt><dd>${esc(s.summary)}</dd><dt>Outcome</dt><dd>${esc(s.outcome)}</dd><dt>Language</dt><dd>${esc(s.language)}</dd>` : ''}
      ${mood(s) ? `<dt>Result</dt><dd class="tags">${mood(s)} ${s.sentiment ? esc(s.sentiment) : ''}</dd>` : ''}
      ${c.handoff ? `<dt>Handoff</dt><dd>${esc(c.handoff.urgency)} — ${esc(c.handoff.reason)} ${c.handoff.transferred ? '(transferred live)' : '(follow-up created)'}</dd>` : ''}
      <dt>Cost</dt><dd>${c.costUsd != null ? inr(c.costUsd * 85) + ' (est.)' : '—'}</dd>
      ${c.latencyMs?.length ? `<dt>Speed</dt><dd>Avg response time: ${average(c.latencyMs)} ms (${c.latencyMs.length} turns)</dd>` : ''}
    </dl>
    <div class="transcript">${c.transcript
      .map((l) => `<div class="msg ${l.role}">${esc(l.text)}</div>`)
      .join('')}${c.toolCalls.map((t) => `<div class="msg tool">${toolLine(t.name, t.args, t.result?.results?.map((r) => r.title))}</div>`).join('')}</div>`;
}

/* ---------- insights ---------- */
const barCard = (title, rows) => {
  const max = Math.max(1, ...rows.map((r) => r.count));
  const bars = rows
    .map(
      (r) => `<div class="bar"><span class="cap">${esc(r.label)}</span><div class="track"><div class="fill" style="width:${(r.count / max) * 100}%;background:var(--brand)"></div></div><b>${r.count}</b></div>`,
    )
    .join('');
  return `<div class="card"><h2>${title}</h2>${bars ? `<div class="bars">${bars}</div>` : '<p class="note">No data yet.</p>'}</div>`;
};
const hourRange = (h) => `${String(h).padStart(2, '0')}:00–${String((h + 1) % 24).padStart(2, '0')}:00`;

loaders.insights = async () => {
  const i = await api('/insights');
  $('#insights').innerHTML = i.conversations
    ? `<div class="stats">
        <div class="stat"><div class="label">Conversations</div><div class="value">${i.conversations}</div></div>
        <div class="stat"><div class="label">Handoff rate</div><div class="value">${i.handoffRatePct}%</div></div>
        <div class="stat"><div class="label">Busiest hour</div><div class="value">${i.busiestHour ? hourRange(i.busiestHour.hour) : '—'}</div></div>
        <div class="stat"><div class="label">Avg response time</div><div class="value">${i.avgLatencyMs != null ? i.avgLatencyMs + ' ms' : '—'}</div></div>
      </div>
      <div class="cards">
        ${barCard('Why customers contact us', i.intents)}
        ${barCard('Languages', i.languages)}
        ${barCard('Sentiment', i.sentiment)}
        ${barCard('Follow-ups by type', i.followUpReasons)}
      </div>`
    : '<p class="empty">No conversations yet. Make a test call first.</p>';
};

/* ---------- follow-ups ---------- */
loaders.followups = async () => {
  const list = await api('/follow-ups');
  $('#followups').innerHTML = list.length
    ? list
        .map(
          (f) => `<div class="row"><div class="main">
            <div class="title">${f.reason === 'handoff' ? '🙋 ' : '✉️ '}${esc(f.message)}</div>
            <div class="sub">${esc(f.name)} · ${esc(f.phone || 'no phone')} · ${fmtTime(f.createdAt)}</div>
          </div>
          <label style="display:flex;gap:6px;align-items:center;font-size:13px"><input type="checkbox" style="width:auto" data-fu="${f.id}" ${f.done ? 'checked' : ''}/> Done</label></div>`,
        )
        .join('')
    : '<p class="empty">Nothing to follow up. 🎉</p>';
  $$('[data-fu]').forEach((cb) =>
    cb.addEventListener('change', async () => {
      await api('/follow-ups/' + cb.dataset.fu, { method: 'PATCH', body: JSON.stringify({ done: cb.checked }) });
      loadStatus();
    }),
  );
};

/* ---------- economics ---------- */
loaders.economics = async () => {
  const [e, biz] = await Promise.all([api('/economics'), api('/business')]);
  const m = e.monthly;
  const a = e.allDay;
  const max = Math.max(m.receptionistCostInr, m.aiCostInr);
  $('#economics').innerHTML = `
    <div class="card headline">
      <h2>24/7 front desk in ${biz.languages.length} languages: AI ${inr(a.aiInr)} vs ${inr(a.humanInr)} for ${esc(e.assumptions.receptionistShifts24x7)} shifts (${Math.abs(a.savingPct)}% ${a.savingPct >= 0 ? 'less' : 'more'})</h2>
      <p class="note">Per month, for the same ${m.calls.toLocaleString('en-IN')} calls. One receptionist per shift at ${inr(m.receptionistCostInr)} a month.</p>
    </div>
    <h3 class="section-title">Against one daytime receptionist</h3>
    <div class="stats">
      <div class="stat"><div class="label">AI front desk / month</div><div class="value">${inr(m.aiCostInr)}</div></div>
      <div class="stat"><div class="label">Receptionist / month</div><div class="value">${inr(m.receptionistCostInr)}</div></div>
      <div class="stat good"><div class="label">Saving</div><div class="value">${m.savingPct}%</div></div>
      <div class="stat"><div class="label">Cost per call (AI vs human)</div><div class="value">${inr(m.costPerCallAiInr)} <span class="note">vs ${inr(m.costPerCallHumanInr)}</span></div></div>
    </div>
    <div class="card">
      <h2>${m.calls.toLocaleString('en-IN')} calls / month · ${m.avgCallMin} min average</h2>
      <div class="bars">
        <div class="bar"><span>Receptionist</span><div class="track"><div class="fill" style="width:${(m.receptionistCostInr / max) * 100}%;background:#b9b4a6"></div></div><b>${inr(m.receptionistCostInr)}</b></div>
        <div class="bar"><span>VaniDesk AI</span><div class="track"><div class="fill" style="width:${(m.aiCostInr / max) * 100}%;background:var(--brand)"></div></div><b>${inr(m.aiCostInr)}</b></div>
      </div>
      <p class="note">Based on: ${esc(e.assumptions.source)}. AI cost ≈ ${inr(e.assumptions.costPerMinInr)}/min including telephony. ${esc(e.assumptions.note)} AI also answers 24/7 in every language at once.</p>
    </div>
    <div class="card" style="margin-top:12px">
      <h2>Measured so far</h2>
      <dl class="kv">
        <dt>Voice calls</dt><dd>${e.measured.voiceCalls} · avg ${e.measured.avgVoiceCallMin} min · ${inr(e.measured.avgCostPerVoiceCallInr)} per call · ${inr(e.measured.avgCostPerVoiceMinInr)}/min (with telephony)</dd>
        <dt>WhatsApp chats</dt><dd>${e.measured.chats} · ${inr(e.measured.avgCostPerChatInr)} per chat</dd>
        <dt>Resolved without staff</dt><dd>${e.measured.resolutionRatePct != null ? e.measured.resolutionRatePct + '%' : '— (no summarised conversations yet)'}</dd>
        <dt>Cost per resolved conversation</dt><dd>${e.measured.costPerResolvedInr != null ? inr(e.measured.costPerResolvedInr) : '—'}</dd>
        <dt>Response time</dt><dd>${e.measured.avgLatencyMs != null ? `avg ${e.measured.avgLatencyMs} ms · 90% within ${e.measured.p90LatencyMs} ms (voice, measured at the server)` : '— (no voice turns timed yet)'}</dd>
      </dl>
    </div>`;
};

/* ---------- setup ---------- */
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
loaders.setup = async () => {
  const b = await api('/business');
  const f = $('#bizForm');
  f.innerHTML = `
    <fieldset><legend>Basics</legend>
      <div class="grid2">
        <label>Business name<input name="name" value="${esc(b.name)}"/></label>
        <label>Type<input name="type" value="${esc(b.type)}"/></label>
      </div>
      <label>Address<input name="address" value="${esc(b.address)}"/></label>
      <label>Greeting<input name="greeting" value="${esc(b.greeting)}"/></label>
      <div class="grid2">
        <label>Languages (comma separated)<input name="languages" value="${esc(b.languages.join(', '))}"/></label>
        <label>Slot length (minutes)<input name="slotMinutes" type="number" min="5" value="${esc(b.slotMinutes)}"/></label>
      </div>
    </fieldset>
    <fieldset><legend>Opening hours <span class="note">(e.g. 10:00-13:30, 16:30-20:30 — empty = closed)</span></legend>
      ${DAYS.map((d) => `<label>${d.toUpperCase()}<input name="hours_${d}" value="${esc(toRanges(b.hours[d]))}"/></label>`).join('')}
    </fieldset>
    <fieldset id="svcSet"><legend>Services <span class="note">(name, minutes, price ₹)</span></legend>
      ${b.services.map(svcRow).join('')}
      <button type="button" class="ghost small" id="addSvc">+ Add service</button>
    </fieldset>
    <fieldset id="faqSet"><legend>FAQs</legend>
      ${b.faqs.map(faqRow).join('')}
      <button type="button" class="ghost small" id="addFaq">+ Add FAQ</button>
    </fieldset>
    <fieldset id="kbSet"><legend>Knowledge base <span class="note">(searched when a question is not in the FAQs; up to 30 entries)</span></legend>
      ${(b.knowledge || []).map(kbRow).join('')}
      <button type="button" class="ghost small" id="addKb">+ Add entry</button>
    </fieldset>
    <fieldset><legend>Rules for the agent (one per line)</legend>
      <textarea name="policies" rows="4" aria-label="Rules for the agent, one per line">${esc(b.policies.join('\n'))}</textarea>
    </fieldset>`;
  $('#addSvc').onclick = () => $('#addSvc').insertAdjacentHTML('beforebegin', svcRow({ name: '', durationMin: 30 }));
  $('#addFaq').onclick = () => $('#addFaq').insertAdjacentHTML('beforebegin', faqRow({ q: '', a: '' }));
  $('#addKb').onclick = () => $('#addKb').insertAdjacentHTML('beforebegin', kbRow({ title: '', text: '' }));
  f.onclick = (e) => e.target.matches('[data-del]') && e.target.parentElement.remove();
};
const svcRow = (s) =>
  `<div class="line-row svc"><input placeholder="Service" aria-label="Service name" data-k="name" value="${esc(s.name)}"/><input type="number" placeholder="Minutes" aria-label="Duration in minutes" data-k="durationMin" value="${esc(s.durationMin)}"/><input type="number" placeholder="Price ₹" aria-label="Price in rupees" data-k="priceInr" value="${esc(s.priceInr)}"/><button type="button" class="ghost small" aria-label="Remove" data-del>✕</button></div>`;
const faqRow = (q) =>
  `<div class="line-row"><input placeholder="Question" aria-label="Question" data-k="q" value="${esc(q.q)}"/><input placeholder="Answer" aria-label="Answer" data-k="a" value="${esc(q.a)}"/><button type="button" class="ghost small" aria-label="Remove" data-del>✕</button></div>`;
const kbRow = (k) =>
  `<div class="kb-row"><input placeholder="Title" aria-label="Knowledge title" data-k="title" value="${esc(k.title)}"/><button type="button" class="ghost small" aria-label="Remove" data-del>✕</button><textarea rows="4" maxlength="2000" placeholder="What the agent should know" aria-label="Knowledge text" data-k="text">${esc(k.text)}</textarea></div>`;
const toRanges =(r = []) => r.reduce((out, t, i) => (i % 2 ? out.slice(0, -1).concat(out.at(-1) + '-' + t) : out.concat(t)), []).join(', ');
const fromRanges = (s) =>
  s.split(',').map((x) => x.trim()).filter(Boolean).flatMap((x) => x.split('-').map((t) => t.trim().padStart(5, '0')));

$('#saveBiz').addEventListener('click', async () => {
  const f = $('#bizForm');
  const v = (n) => f.elements[n].value.trim();
  const rows = (sel) =>
    $$(sel + ' .line-row', f).map((r) => Object.fromEntries($$('input', r).map((i) => [i.dataset.k, i.type === 'number' ? (i.value ? Number(i.value) : undefined) : i.value.trim()])));
  const hours = {};
  for (const d of DAYS) {
    const r = fromRanges(v('hours_' + d));
    if (r.length) hours[d] = r;
  }
  const body = {
    name: v('name'),
    type: v('type'),
    address: v('address'),
    greeting: v('greeting'),
    languages: v('languages').split(',').map((x) => x.trim()).filter(Boolean),
    slotMinutes: Number(v('slotMinutes')) || 30,
    hours,
    services: rows('#svcSet').filter((s) => s.name),
    faqs: rows('#faqSet').filter((q) => q.q && q.a),
    policies: v('policies').split('\n').map((x) => x.trim()).filter(Boolean),
    knowledge: $$('#kbSet .kb-row', f)
      .map((r) => ({ title: $('[data-k="title"]', r).value.trim(), text: $('[data-k="text"]', r).value.trim() }))
      .filter((k) => k.title && k.text),
  };
  try {
    await api('/business', { method: 'PUT', body: JSON.stringify(body) });
    toast('Saved. New calls use the updated details.');
    loadStatus();
  } catch (e) {
    toast(e.message);
  }
});

loadStatus();
setInterval(loadStatus, 15000);
