'use strict';
const URL_ = 'https://lmfcqnoddqoflseaumyu.supabase.co';
const KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxtZmNxbm9kZHFvZmxzZWF1bXl1Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc5ODQzMTMsImV4cCI6MjExMzU2MDMxM30.XP3gXWEosLc5tJYvIRxfRxaP7ertw1AJOcRW7DDNNyc';
const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
const write = (k, v) => { try { v ? localStorage.setItem(k, JSON.stringify(v)) : localStorage.removeItem(k); } catch (e) {} };
const today = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
let session = read('mdcw-session'), data = read('mdcw-data'), tab = 'todo', query = '', queue = [], syncing = false;

function toast(t) { $('msg').textContent = t; $('msg').hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => $('msg').hidden = true, 4000); }

async function auth(grant, body) {
  const r = await fetch(`${URL_}/auth/v1/token?grant_type=${grant}`, { method: 'POST', signal: AbortSignal.timeout(20000), headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { const e = new Error('Login failed. Check email and password.'); e.status = r.status; throw e; }
  const d = await r.json();
  session = { token: d.access_token, refresh: d.refresh_token, email: d.user.email, expires: Date.now() + d.expires_in * 1000 };
  write('mdcw-session', session);
}
let renewing = null; // only one login renewal at a time
const renew = () => renewing ||= auth('refresh_token', { refresh_token: session.refresh }).finally(() => { renewing = null; });
async function api(path, opts = {}) {
  if (Date.now() > session.expires - 60000) {
    try { await renew(); }
    catch (e) { if (e.status === 400 || e.status === 401) logout(); if (!e.status || e.status >= 500) throw e; throw new Error('Please log in again.'); }
  }
  const r = await fetch(URL_ + path, { signal: AbortSignal.timeout(45000), ...opts, headers: { apikey: KEY, Authorization: `Bearer ${session.token}`, ...opts.headers } });
  if (!r.ok) { const d = await r.json().catch(() => ({})); throw new Error(`${r.status} ${d.message || d.error || ''}`); }
  return r.json();
}
const rpc = (name, args = {}) => api('/rest/v1/rpc/' + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(args) });
const me = () => (data?.employees || []).find(e => (e.email || '').trim().toLowerCase() === session.email.toLowerCase());

// Photos wait in IndexedDB until the server confirms them, so they survive closing the app
const openDB = new Promise((ok, no) => { const r = indexedDB.open('mdcw', 1); r.onupgradeneeded = () => r.result.createObjectStore('queue', { keyPath: 'key' }); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function store(mode, run) {
  const db = await openDB;
  return new Promise((ok, no) => { const t = db.transaction('queue', mode), r = run(t.objectStore('queue')); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); });
}
const mineQueued = () => queue.filter(q => q.owner === session?.email);
async function drop(item) { await store('readwrite', s => s.delete(item.key)); queue = queue.filter(q => q !== item); URL.revokeObjectURL(item.preview); }
function localLog(id, date) {
  const saved = data.washLogs.find(l => l.customerId === id && l.date === date);
  const waiting = mineQueued().filter(q => q.id === id && q.date === date);
  if (!waiting.length) return saved;
  const log = { ...saved, damagePhotos: [...(saved?.damagePhotos || [])] };
  for (const q of waiting) {
    if (q.slot === 'damage') log.damagePhotos.push({ url: q.preview, waiting: true });
    else { log[q.slot + 'Photo'] = q.preview; log[q.slot + 'Waiting'] = true; }
    if (q.slot === 'after') log.status = 'Completed'; else if (log.status !== 'Completed') log.status = 'In Progress';
  }
  return log;
}

// Same scheduling rules as the owner app
function washDay(c, date) {
  if (c.status !== 'Active') return false;
  if (c.plan === 'Daily') return true;
  if (c.plan === 'One-time') return c.startDate === date;
  const target = new Date(date + 'T00:00:00'), start = new Date((c.startDate || date) + 'T00:00:00');
  if (c.plan === 'Weekly') return start.getDay() === target.getDay();
  if (c.plan !== 'Alternate Days' || !c.startDate) return false;
  const diff = Math.round((target - start) / 86400000);
  return diff >= 0 && diff % 2 === 0;
}
function jobs() {
  const date = today(), mine = me().id;
  return data.customers.map(c => {
    const log = localLog(c.id, date);
    if (!log && !washDay(c, date)) return null;
    if ((log?.employeeId || c.assignedEmployeeId) !== mine || log?.status === 'Skipped') return null;
    return { c, log: log || {}, time: log?.time || c.preferredTime || '08:00' };
  }).filter(Boolean).sort((a, b) => (a.log.status === 'Completed') - (b.log.status === 'Completed') || a.time.localeCompare(b.time));
}

function myWork(id) {
  const ago = n => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
  const count = iso => data.washLogs.filter(l => l.employeeId === id && l.status === 'Completed' && l.date === iso).length;
  const month = data.washLogs.filter(l => l.employeeId === id && l.status === 'Completed' && String(l.date).startsWith(ago(0).toLocaleDateString('en-CA').slice(0, 7))).length;
  const week = [6, 5, 4, 3, 2, 1, 0].map(n => ({ day: ago(n).toLocaleDateString('en-IN', { weekday: 'short' }), n: count(ago(n).toLocaleDateString('en-CA')) }));
  const top = Math.max(1, ...week.map(w => w.n));
  return `<div class="card"><p class="label">My work</p><div class="totals"><span><b>${week.reduce((t, w) => t + w.n, 0)}</b>last 7 days</span><span><b>${month}</b>this month</span></div>
    <div class="chart">${week.map(w => `<span><em>${w.n}</em><i style="height:${Math.round(w.n / top * 60) + 2}px"></i>${w.day}</span>`).join('')}</div></div>`;
}
let monthShift = 0, pickedDay = null;
// Past days show what was recorded; today and later show what is planned
function jobsOn(date) {
  const mine = me().id, now = today();
  return data.customers.map(c => {
    const log = data.washLogs.find(l => l.customerId === c.id && l.date === date);
    if (log?.status === 'Skipped') return null;
    if (date < now ? !log : !log && !washDay(c, date)) return null;
    if ((log?.employeeId || c.assignedEmployeeId) !== mine) return null;
    return { c, done: log?.status === 'Completed', time: log?.time || c.preferredTime || '08:00' };
  }).filter(Boolean).sort((a, b) => a.time.localeCompare(b.time));
}
function calendarView() {
  const first = new Date(); first.setDate(1); first.setMonth(first.getMonth() + monthShift);
  const ym = first.toLocaleDateString('en-CA').slice(0, 7);
  const days = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const sel = pickedDay?.startsWith(ym) ? pickedDay : monthShift === 0 ? today() : ym + '-01';
  const cells = Array.from({ length: days }, (_, i) => {
    const date = `${ym}-${String(i + 1).padStart(2, '0')}`, n = jobsOn(date).length;
    return `<button data-day="${date}" class="${date === today() ? 'now' : ''}" aria-pressed="${date === sel}" aria-label="${date}, ${n} jobs">${i + 1}<b>${n || ''}</b></button>`;
  }).join('');
  const list = jobsOn(sel);
  return `<div class="card"><div class="month"><button data-month="-1" aria-label="Previous month">‹</button><strong>${first.toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })}</strong><button data-month="1" aria-label="Next month">›</button></div>
    <div class="cal">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map(d => `<small>${d}</small>`).join('')}${'<span></span>'.repeat((first.getDay() + 6) % 7)}${cells}</div></div>
    <p class="label">${new Date(sel + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}: ${list.length} job${list.length === 1 ? '' : 's'}</p>
    ${list.map(j => { const id = `cal-${sel}-${j.c.id}`; return `<details class="card" data-id="${esc(id)}" ${opened.has(id) ? 'open' : ''}><summary class="dayjob"><b>${esc(j.c.carNumber || 'Car')}</b><span>${esc(j.c.name)}</span><span>${j.done ? '✓ Done' : esc(j.time)}</span></summary>
      <p>${esc([j.c.carMake, j.c.carModel].filter(Boolean).join(' ') || 'Car')} · ${esc(j.c.plan)} · ${esc(j.time)}</p><p>${esc(j.c.address || 'No address saved.')}</p>
      ${j.c.address ? `<div class="links"><a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(j.c.address)}">Directions</a></div>` : ''}</details>`; }).join('') || '<div class="card">No jobs on this day.</div>'}`;
}
const opened = new Set(); // drop-downs stay open when the screen refreshes
let picked = null; // a car the worker chose to do first
function nextView(todo) {
  const j = todo.find(x => x.c.id === picked) || todo.find(x => x.log.status === 'In Progress') || todo[0];
  const c = j.c, later = todo.filter(x => x !== j);
  return `<section class="card next"><p class="label">Next car</p><h2>${esc(c.carNumber || 'Car')}</h2>
    <p class="meta">${carName(c)} · ${esc(c.name)} · ${esc(j.time)}</p><p>${esc(c.address)}</p>
    ${c.address ? `<div class="links"><a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.address)}">Directions</a></div>` : '<p class="step">No address saved. Ask the owner.</p>'}
    ${action(j)}${j.log.beforePhoto ? `<div class="steps">${shot(j, 'before', 'Before')}${shot(j, 'after', 'After')}</div>` : ''}${damage(j)}</section>
    ${later.length ? `<p class="label">Later</p>${later.map(x => `<button class="card later" data-pick="${esc(x.c.id)}"><b>${esc(x.c.carNumber || 'Car')}</b><span>${esc(x.c.name)}</span><span>${esc(x.time)}</span></button>`).join('')}` : ''}`;
}
function render() {
  $('out').hidden = !session;
  if (!session) {
    $('main').innerHTML = '<form class="card" id="login"><h1>Worker login</h1><p>See your washes for today.</p><input id="em" type="email" placeholder="Email" autocomplete="username" required><input id="pw" type="password" placeholder="Password" autocomplete="current-password" required><button>Log in</button></form>';
    $('login').onsubmit = async e => {
      e.preventDefault();
      const go = e.target.querySelector('button'); go.disabled = true; go.textContent = 'Logging in…';
      try { await auth('password', { email: $('em').value, password: $('pw').value }); render(); refresh(); sync(); }
      catch (err) { toast(err.status ? err.message : 'No internet. Check your connection and try again.'); go.disabled = false; go.textContent = 'Log in'; }
    };
    return;
  }
  if (!data || !me()) {
    $('main').innerHTML = `<div class="card"><h2>${data ? 'Account not linked' : 'Loading…'}</h2><p>${data ? 'Ask the owner to add ' + esc(session.email) + ' to your team profile.' : 'An internet connection is needed the first time.'}</p><button class="wide" data-refresh>Refresh</button><button class="wide" data-logout>Log out</button></div>`;
    return;
  }
  const list = jobs(), done = list.filter(j => j.log.status === 'Completed');
  const todo = list.filter(j => j.log.status !== 'Completed'), shown = tab === 'done' ? done : todo;
  const empty = tab === 'done' ? 'Finished washes will appear here.' : list.length ? 'All washes are done for today.' : 'No washes assigned today.';
  const typing = document.activeElement?.id === 'find';
  if (shown.length < 4) query = '';
  $('main').innerHTML = `<div class="hero"><h1>Hi ${esc(me().name)}</h1><p>${done.length} of ${list.length} washes done today</p><div class="bar"><i style="width:${list.length ? done.length / list.length * 100 : 0}%"></i></div></div>
  ${tab === 'done' && shown.length > 3 ? `<input id="find" type="search" aria-label="Search washes" placeholder="Search car number, name or area" value="${esc(query)}">` : ''}
  ${syncBar()}
  <div class="list">${tab === 'todo' && shown.length ? nextView(shown) : tab === 'todo' && done.length ? '<div class="card alldone"><span>✓</span><h2>All done for today</h2><p>Great work. New jobs will appear here.</p></div>' : shown.map(j => card(j, opened.has(j.c.id))).join('') || `<p class="card">${empty}</p>`}</div>
  <nav><button data-tab="todo" ${tab === 'todo' ? 'aria-current="page"' : ''}>To do (${todo.length})</button><button data-tab="done" ${tab === 'done' ? 'aria-current="page"' : ''}>Done (${done.length})</button><button data-tab="calendar" ${tab === 'calendar' ? 'aria-current="page"' : ''}>Calendar</button><button data-tab="profile" ${tab === 'profile' ? 'aria-current="page"' : ''}>Profile</button></nav>`;
  if (tab === 'profile') {
    const e = me(), name = e.name || session.email;
    const row = (k, v) => v ? `<div class="row"><p>${k}</p><b>${esc(v)}</b></div>` : '';
    $('main').querySelectorAll(':scope > :not(nav)').forEach(el => el.remove());
    $('main').insertAdjacentHTML('afterbegin', `<div class="hero profile"><span class="avatar">${esc(name.trim().charAt(0).toUpperCase())}</span><h1>${esc(name)}</h1><p>${esc(e.role || 'Washer')}</p></div>
      <div class="card">${row('Phone', e.phone)}${row('Email', session.email)}${row('Washes today', done.length + ' of ' + list.length + ' done')}${row('Customers assigned', String(data.customers.filter(c => c.assignedEmployeeId === e.id).length))}</div>
      ${myWork(e.id)}${syncBar()}<div class="card"><p>To change your details, ask the owner.</p><button class="wide" data-refresh>Refresh my jobs</button><button class="wide" data-logout>Log out</button></div>`);
  }
  if (tab === 'calendar') {
    $('main').querySelectorAll(':scope > :not(nav)').forEach(el => el.remove());
    $('main').insertAdjacentHTML('afterbegin', calendarView());
  }
  filter();
  if (typing) $('find')?.focus();
}
const carName = c => esc([c.carMake, c.carModel].filter(Boolean).join(' ') || 'Car');
const CAM = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
function shot(j, slot, label) {
  const url = j.log[slot + 'Photo'];
  const inner = `${url ? `<img src="${esc(url)}" alt="${label} photo">` : CAM}<span>${label}${url ? (j.log[slot + 'Waiting'] ? ' · Saved on phone' : ' · Retake') : ''}</span>`;
  return url ? `<button class="shot" data-shoot="${slot}" data-id="${esc(j.c.id)}">${inner}</button>` : `<div class="shot">${inner}</div>`;
}
function action(j) {
  const { c, log } = j;
  if (log.status === 'Completed') return '';
  const next = log.beforePhoto ? 'after' : 'before';
  return `<p class="step">${next === 'before' ? 'Step 1 of 2: photograph the car before washing.' : 'Step 2 of 2: wash the car, then take the after photo.'}</p><button class="btn" data-shoot="${next}" data-id="${esc(c.id)}">${CAM} Take ${next} photo</button>`;
}
function damage(j) {
  const list = j.log.damagePhotos || [];
  return `${list.length ? `<p class="step">Damage or issue photos</p><div class="damage">${list.map(p => `<a href="${esc(p.url)}" target="_blank" rel="noopener"><img src="${esc(p.url)}" alt="Damage photo"></a>`).join('')}</div>` : ''}<button class="wide" data-shoot="damage" data-id="${esc(j.c.id)}">${CAM} Add damage photo (optional)</button>`;
}
function syncBar() {
  const n = mineQueued().length, bad = mineQueued().find(q => q.error);
  if (!n) return navigator.onLine ? '' : '<p class="card">No internet. You can keep working; photos will be saved on this phone.</p>';
  return `<div class="card" role="status"><b>${n} photo${n > 1 ? 's' : ''} waiting to upload</b><p>${bad ? esc(bad.error) : syncing ? 'Uploading…' : 'They will upload when the internet is back.'}</p>${syncing ? '' : '<button class="wide" data-sync>Upload now</button>'}${bad && !syncing ? '<button class="wide" data-discard>Delete the failed photo</button>' : ''}</div>`;
}
function filter() {
  document.querySelectorAll('.list [data-find]').forEach(d => d.hidden = !d.dataset.find.includes(query.trim().toLowerCase()));
}
function card(j, open) {
  const { c, log } = j, finished = log.status === 'Completed';
  const title = `<span class="name"><b>${carName(c)}</b><small>${esc(c.carNumber)}</small></span><span class="time">${finished ? '✓ Done' : esc(j.time)}</span>`;
  const info = finished ? `` : `<p class="who"><b>${esc(c.name)}</b>${esc(c.address)}</p>
  ${c.address ? `<div class="links"><a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(c.address)}">Directions</a></div>` : '<p class="step">No address saved. Ask the owner.</p>'}`;
  return `<details class="card" data-id="${esc(c.id)}" data-find="${esc([c.carNumber, c.name, c.address, c.carMake, c.carModel].join(' ').toLowerCase())}" ${open ? 'open' : ''}><summary>${title}</summary>${info}<div class="steps">${shot(j, 'before', 'Before')}${shot(j, 'after', 'After')}</div>${action(j)}${damage(j)}</details>`;
}

async function refresh() {
  if (!session) return;
  try { const fresh = await rpc('worker_state'); if (!session) return; data = fresh; write('mdcw-data', data); render(); }
  catch (e) { toast(navigator.onLine ? e.message : 'Offline. Showing saved jobs.'); }
}

async function shrink(file) {
  let img;
  try { img = await createImageBitmap(file); }
  catch (e) {
    img = new Image(); img.src = URL.createObjectURL(file);
    try { await img.decode(); } catch (x) { throw new Error('format'); }
  }
  const s = Math.min(1, 1200 / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.8));
  if (!blob) throw new Error('format');
  return blob;
}

// The server writes only this wash, so two saves cannot overwrite each other
async function saveLog(customerId, date, patch) {
  const log = await rpc('worker_save', { p_customer: customerId, p_date: date, p_patch: patch });
  data.washLogs = [...data.washLogs.filter(l => !(l.customerId === customerId && l.date === date)), log];
  write('mdcw-data', data);
}

function explain(e) {
  const m = e.message || '';
  const why = m === 'format' ? 'This photo could not be read. Set the camera to JPEG and take it again.'
    : /not assigned to you/i.test(m) ? 'This car is no longer assigned to you. Tell the owner.'
    : /bucket not found/i.test(m) ? 'Photo storage is not set up. Ask the owner to run schema.sql in Supabase.'
    : /row-level security|unauthori[sz]ed|^403/i.test(m) ? 'No permission to save. Ask the owner to run schema.sql in Supabase.'
    : /jwt|^401|log in/i.test(m) ? 'Your login expired. Log out and log in again.'
    : /fetch|network|load failed|timeout|abort/i.test(m) ? 'No internet connection. Move to better signal and try again.'
    : 'The photo could not be uploaded.';
  return m && m !== 'format' ? `${why} (${m})` : why;
}
let shooting = null;
function shoot(slot, id) {
  shooting = { slot, id, date: today() };
  $('cam').value = ''; $('cam').click();
}
// The camera input lives outside <main>, so redrawing the screen never loses a photo
$('cam').onchange = async () => {
  const file = $('cam').files[0];
  if (!file || !shooting) return;
  const job = shooting;
  try {
    const item = { ...job, key: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, at: new Date().toISOString(), owner: session.email, blob: await shrink(file) };
    await store('readwrite', s => s.put(item));
    // a retake replaces the earlier unsent photo
    if (job.slot !== 'damage') for (const old of mineQueued().filter(q => q.id === job.id && q.date === job.date && q.slot === job.slot)) await drop(old);
    queue.push({ ...item, preview: URL.createObjectURL(item.blob) });
    toast('Photo saved on phone.'); render(); sync();
  } catch (e) { toast(e.message === 'format' ? explain(e) : 'Could not save the photo. Free some phone space and take it again.'); }
};
async function sync() {
  if (syncing || !session || !navigator.onLine) return;
  syncing = true; mineQueued().forEach(q => q.error = ''); render();
  let item;
  try {
    while (session && (item = mineQueued().find(q => !q.error))) {
      try {
      const { slot, id, date, at, blob } = item;
      const path = `washes/${encodeURIComponent(id)}/${date}/${slot}-${Date.parse(at)}.jpg`;
      try { await api(`/storage/v1/object/car-photos/${path}`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: blob }); }
      catch (e) { if (!/already exists|duplicate/i.test(e.message)) throw e; }
      const url = `${URL_}/storage/v1/object/public/car-photos/${path}`;
      await saveLog(id, date, slot === 'damage' ? { damage: { url, path, at } } : { [slot + 'Photo']: url, [slot + 'PhotoPath']: path, [slot + 'At']: at, status: slot === 'after' ? 'Completed' : 'In Progress' });
      await drop(item);
      if (!mineQueued().length) toast('All photos uploaded.');
      } catch (e) {
        console.error(e);
        // no signal: stop and try later. Anything else: mark this photo and carry on with the others
        if (e instanceof TypeError || /Timeout|Abort/.test(e.name) || /^5\d\d|log in/i.test(e.message)) break;
        item.error = explain(e);
      }
    }
  } catch (e) { console.error(e); }
  syncing = false; render();
}

function logout() { session = data = null; write('mdcw-session'); write('mdcw-data'); render(); }
$('out').onclick = () => { const n = mineQueued().length; if (!n || confirm(`${n} photo(s) are not uploaded yet. They stay on this phone and upload when you log in again. Log out?`)) logout(); };
document.addEventListener('click', e => { const t = e.target.closest('[data-tab]'); if (t) { tab = t.dataset.tab; render(); scrollTo(0, 0); } if (e.target.closest('[data-refresh]')) refresh(); });
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.month) { monthShift += Number(b.dataset.month); render(); }
  if (b.dataset.day) { pickedDay = b.dataset.day; render(); }
  if (b.dataset.pick) { picked = b.dataset.pick; render(); scrollTo(0, 0); }
  if (b.dataset.shoot) shoot(b.dataset.shoot, b.dataset.id);
  if ('sync' in b.dataset) sync();
  if ('logout' in b.dataset) $('out').click();
  if ('discard' in b.dataset && confirm('Delete this photo? It has not been uploaded.')) drop(mineQueued().find(q => q.error)).then(() => { render(); sync(); });
});
document.addEventListener('input', e => { if (e.target.id === 'find') { query = e.target.value; filter(); } });
document.addEventListener('visibilitychange', () => { if (!document.hidden) { if (session) render(); refresh(); sync(); } });
addEventListener('online', () => { render(); refresh(); sync(); });
addEventListener('offline', () => render());
setInterval(() => { if (mineQueued().some(q => !q.error)) sync(); }, 30000);
// Pick up the owner's changes without pressing Refresh
setInterval(() => { if (!document.hidden && navigator.onLine && !syncing && document.activeElement?.id !== 'find') refresh(); }, 30000);
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
store('readonly', s => s.getAll()).then(items => { queue = items.map(q => ({ ...q, preview: URL.createObjectURL(q.blob) })); }).catch(() => toast('This phone cannot save photos offline.')).finally(() => { render(); refresh(); sync(); });

document.addEventListener('toggle', e => { const d = e.target; if (d.dataset?.id) d.open ? opened.add(d.dataset.id) : opened.delete(d.dataset.id); }, true);
