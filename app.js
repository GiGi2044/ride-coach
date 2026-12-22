import { $, el, stats, legend, lineChart, workoutCard } from './core/charts.js';
import { fmtTime, scale } from './core/workout.js';
import { parseRequest } from './core/parse.js';
import { loadHistory, bestCurve, estimateFtp, localDay, addDays, daysBetween } from './core/metrics.js';
import { recommend, GOALS } from './coach/recommend.js';
import { client, sync, plan, unplan, listPlanned, trace } from './api/intervals.js';

const FOCUS = { recovery: 'Recovery', endurance: 'Endurance', tempo: 'Tempo', sweetspot: 'Sweet spot', threshold: 'Threshold', vo2: 'VO2 max', sprint: 'Sprints' };
const store = { get: (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
const date = (d, o = { weekday: 'short', day: 'numeric', month: 'short' }) => new Date(`${d}T12:00`).toLocaleDateString('en-GB', o);
const signed = (n) => { n = Math.round(n); return `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`; };
const today = () => localDay(new Date());
const VIEWS = ['welcome', 'today', 'build', 'fitness', 'settings'];

let call = null, data = null, demo = null, tab = 'today', built = null, ride = null, rideTrace = null, redraw = () => {}, session = 0;
const ftp = () => data.ftp ?? 200;
const rides = () => data.activities.filter((a) => a.ride);
const notice = (t) => { $('#notice').textContent = t ?? ''; $('#notice').hidden = !t; };

function standing() {
  if (demo) return 'Simulated rides. Nothing is sent to Zwift.';
  if (!data.ftp) return 'No cycling FTP set in Intervals.icu, so 200 W is used as a placeholder.';
  if (!data.zwift) return 'Zwift is not connected in Intervals.icu yet, so workouts will not reach it. Connect it in the Intervals.icu settings.';
  return null;
}

// ---- sending to Zwift ----
async function send(w, day) {
  if (day < today()) throw new Error('Pick today or a later day.');
  if (demo) {
    data.planned = [...data.planned.filter((p) => p.day !== day), { id: day, day, name: w.name, duration: null, mine: true }];
    drawPlanned();
    return 'Demo: this would now be on your calendar.';
  }
  const old = data.planned.find((p) => p.mine && p.day === day);
  if (old && !confirm(`Replace "${old.name}" on ${date(day)}?`)) return 'Kept the workout that was already planned.';
  const r = await plan(call, w, day, device());
  try { data.planned = await listPlanned(call, today()); saveCache(); drawPlanned(); } catch { /* the workout itself was accepted */ }
  if (!r.lengthOk) return `Sent, but Intervals.icu read it as ${fmtTime(r.got)}. Check it there before riding.`;
  if (!data.zwift) return 'On your Intervals.icu calendar. Connect Zwift there to pass it on.';
  return daysBetween(today(), day) > 6 ? 'On your Intervals.icu calendar. It goes to Zwift about a week before the day.'
    : 'On your Intervals.icu calendar, which passes it to Zwift. Look under Workouts, Custom, Intervals.icu.';
}
const device = () => { let d = store.get('device'); if (!d) store.set('device', (d = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join(''))); return d; };
const action = (dayInput) => ({ label: 'Send to Zwift', run: (w) => { if (!$(dayInput).value) throw new Error('Pick a day.'); return send(w, $(dayInput).value); } });

// ---- views ----
function drawPlanned() {
  $('#plannedCard').hidden = !data.planned.length;
  $('#planned').replaceChildren(...data.planned.map((p) => {
    const remove = p.mine ? el('button', { textContent: 'Remove', onclick: async () => {
      if (!confirm(`Remove "${p.name}" from ${date(p.day)}?`)) return;
      remove.disabled = true;
      try { if (!demo) await unplan(call, p.id); data.planned = data.planned.filter((x) => x !== p); if (!demo) saveCache(); drawPlanned(); } catch (e) { remove.disabled = false; notice(e.message); }
    } }) : null;
    return el('div', { className: 'item' }, el('div', {}, p.name ?? 'Workout', el('small', { textContent: `${date(p.day)}${p.duration ? `, ${fmtTime(p.duration)}` : ''}` }),
      p.error ? el('small', { textContent: `Zwift problem: ${p.error}` }) : null), remove);
  }));
}
function drawToday() {
  drawPlanned();
  if (!$('#ask').checkValidity()) return;
  store.set('prefs', { minutes: $('#minutes').value, goal: $('#goal').value });
  const r = recommend({ rides: data.activities, day: $('#day').value, minutes: Number($('#minutes').value), feel: $('#feel').value, goal: $('#goal').value });
  $('#why').replaceChildren(...r.why.map((t) => el('li', { textContent: t })));
  redraw = workoutCard($('#coachCard'), r.workout, ftp(), { download: false, action: action('#day') });
}
function drawBuild() {
  if (!built) return;
  const k = +$('#scale').value;
  $('#scaleText').textContent = `${k}%`;
  redraw = workoutCard($('#buildCard'), k === 100 ? built : scale(built, k / 100), ftp(), { download: false, action: action('#buildDay') });
}
function drawFitness() {
  const h = loadHistory(data.activities, addDays(today(), -1)), now = h.at(-1);
  if (now) {
    const form = Math.round(now.fitness - now.fatigue);
    $('#stats').replaceChildren(stats([['Fitness', Math.round(now.fitness)], ['Fatigue', Math.round(now.fatigue)], [`Form: ${form < -25 ? 'very tired' : form < -10 ? 'building' : form <= 5 ? 'balanced' : 'fresh'}`, signed(form)], ['FTP', `${ftp()} W`]]));
    const view = h.slice(-90), n = Math.max(1, view.length - 1), short = (d) => date(d, { day: 'numeric', month: 'short' });
    lineChart($('#load'), { label: 'Fitness and fatigue by day', height: 210, xs: view.map((_, i) => i / n), fmtX: (i) => date(view[i].day), ticks: view.map((d, i) => [i / n, short(d.day)]).filter((_, i) => i % 14 === 0),
      series: [{ name: 'Fitness', color: 'var(--s1)', values: view.map((d) => d.fitness), area: true }, { name: 'Fatigue', color: 'var(--s2)', values: view.map((d) => d.fatigue) }] });
    $('#loadLegend').replaceChildren(legend([['Fitness', 'var(--s1)', 1], ['Fatigue', 'var(--s2)', 1]]));
  } else $('#stats').textContent = 'No training load yet. Rides appear here after they reach Intervals.icu.';
  const est = estimateFtp(rides(), today());
  $('#ftpNote').textContent = est == null ? 'No 20-minute effort in the last 90 days to estimate FTP from.'
    : est > ftp() ? `Your best 20 minutes suggest an FTP of about ${est} W, above your setting of ${ftp()} W. To use it, change it in both Intervals.icu and Zwift.`
      : `Your best recent 20 minutes suggest an FTP of at least ${est} W.`;
  const best = bestCurve(rides().filter((r) => daysBetween(r.day, today()) <= 90)), ds = Object.keys(best).map(Number);
  if (ds.length > 1) {
    const lg = (d) => (Math.log(d) - Math.log(ds[0])) / (Math.log(ds.at(-1)) - Math.log(ds[0]));
    const series = [{ name: 'Best', color: 'var(--s1)', values: ds.map((d) => best[d]) }];
    if (ride) series.push({ name: 'Selected ride', color: 'var(--s2)', values: ds.map((d) => ride.curve[d] ?? null) });
    lineChart($('#curve'), { label: 'Best power by duration', unit: ' W', height: 200, xs: ds.map(lg), fmtX: (i) => fmtTime(ds[i]), ticks: [5, 30, 300, 1200, 3600].filter((d) => d <= ds.at(-1)).map((d) => [lg(d), fmtTime(d)]), series });
    $('#curveLegend').replaceChildren(ride ? legend(series.map((s) => [s.name, s.color, 1])) : '');
  } else $('#curve').textContent = 'No power data in this period.';
  $('#rideCard').hidden = !ride;
  if (ride) {
    $('#rideTitle').textContent = ride.name;
    $('#rideSub').textContent = [date(ride.day), fmtTime(Math.round(ride.duration / 60) * 60), ride.np && `${ride.np} W normalized`, ride.avgHr && `${ride.avgHr} bpm average`].filter(Boolean).join(', ');
    const t = rideTrace, plot = (host, v, label, unit, min) => {
      host.hidden = !v;
      if (!v) return;
      const mins = (v.length * t.step) / 60, st = mins > 80 ? 30 : mins > 40 ? 15 : 5, ticks = [];
      for (let m = 0; m <= mins; m += st) ticks.push([m / mins, `${m} min`]);
      const box = el('div');
      host.replaceChildren(el('p', { className: 'sub', style: 'margin:8px 0 0', textContent: label }), box);
      lineChart(box, { label, unit, min, height: 140, ticks, xs: v.map((_, i) => i / Math.max(1, v.length - 1)), fmtX: (i) => fmtTime(i * t.step), series: [{ name: '', color: 'var(--s1)', values: v, thin: true }] });
    };
    if (!t) { $('#ridePower').hidden = false; $('#ridePower').textContent = 'Loading…'; $('#rideHr').hidden = true; }
    else if (t.error) $('#ridePower').textContent = t.error;
    else {
      plot($('#ridePower'), t.power, 'Power (watts)', ' W', 0);
      plot($('#rideHr'), t.hr, 'Heart rate (bpm)', ' bpm', t.hr ? Math.min(...t.hr.filter((x) => x != null)) : 0);
    }
  }
  $('#rides').replaceChildren(...rides().slice(-20).reverse().map((r) => el('button', { className: 'item', onclick: () => openRide(r) },
    el('span', {}, r.name, el('small', { textContent: [date(r.day), fmtTime(Math.round(r.duration / 60) * 60), FOCUS[r.focus]].filter(Boolean).join(', ') })),
    el('span', { className: 'num', textContent: r.tss == null ? '–' : `Load ${Math.round(r.tss)}` }))));
  if (!rides().length) $('#rides').textContent = 'No rides yet.';
  redraw = drawFitness;
}
async function openRide(r) {
  ride = r; rideTrace = null; drawFitness();
  $('#rideCard').scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  let t;
  try { t = demo ? demo.traces[r.id] : await trace(call, r.id); if (!t.power && !t.hr) t = { error: 'No power or heart rate recorded.' }; } catch (e) { t = { error: e.message }; }
  if (ride === r) { rideTrace = t; if (tab === 'fitness') drawFitness(); }
}
function drawSettings() {
  $('#connection').replaceChildren(el('ul', { className: 'notes' }, ...(demo ? ['Using simulated rides'] : [
    'Intervals.icu: connected', `Zwift through Intervals.icu: ${data.zwift ? 'connected' : 'not connected'}`,
    `${data.activities.length} activities from the last 180 days`, `Last synced ${new Date(data.syncedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}`,
    ...(data.hidden ? [`Activities that came from Strava: ${data.hidden}. Strava does not let other apps read them. Connect Zwift to Intervals.icu directly instead.`] : []),
  ]).map((t) => el('li', { textContent: t }))));
  $('#ftpInfo').textContent = demo ? `${ftp()} W, simulated.` : data.ftp ? `${data.ftp} W, from Intervals.icu. Set the same value in Zwift so your targets match.` : 'Not set. Add your cycling FTP in the Intervals.icu settings, then sync.';
  $('#resync').hidden = Boolean(demo); $('#disconnect').textContent = demo ? 'Leave demo' : 'Disconnect';
  redraw = () => {};
}
const DRAW = { today: drawToday, build: drawBuild, fitness: drawFitness, settings: drawSettings };
function show(t) {
  for (const v of VIEWS) $(`#${v}`).hidden = v !== t;
  $('#tabs').hidden = t === 'welcome';
  document.querySelectorAll('#tabs button').forEach((b) => (b.dataset.tab === t ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  if (t !== 'welcome') { tab = t; notice(standing()); DRAW[t](); } else notice(null);
}

// ---- data ----
const saveCache = () => { try { store.set('cache', data); } catch { /* storage full: the app still works online */ } };
async function refresh() {
  const mine = session, fresh = await sync(call, today());
  if (mine !== session) return; // disconnected meanwhile
  data = fresh; saveCache();
}
function enter() {
  for (const id of ['#day', '#buildDay']) { $(id).value = today(); $(id).min = today(); }
  show('today');
}
$('#connect').onsubmit = async (e) => {
  e.preventDefault();
  const key = $('#key').value.trim(), btn = $('#connect button');
  btn.disabled = true; $('#connectMsg').textContent = 'Connecting…';
  try { call = client(key); await refresh(); store.set('key', key); $('#key').value = ''; $('#connectMsg').textContent = ''; enter(); } catch (x) { call = null; $('#connectMsg').textContent = x.message; }
  btn.disabled = false;
};
$('#tryDemo').onclick = async () => {
  try {
    const raw = await (await fetch('demo.json')).json(), t = today();
    demo = { traces: Object.fromEntries(raw.rides.map((r) => [r.id, r.trace])) };
    data = { ftp: raw.ftp, zwift: true, hidden: 0, planned: [], syncedAt: Date.now(), activities: raw.rides.map(({ trace: _, ago, ...r }) => ({ ...r, day: addDays(t, -ago), start: `${addDays(t, -ago)}T18:00:00` })) };
    enter();
  } catch { $('#connectMsg').textContent = 'Could not load the simulated rides.'; }
};
$('#resync').onclick = async () => {
  $('#resync').disabled = true; $('#settingsMsg').textContent = 'Syncing…';
  try { await refresh(); $('#settingsMsg').textContent = 'Up to date.'; if (tab === 'settings') show('settings'); } catch (e) { $('#settingsMsg').textContent = e.message; }
  $('#resync').disabled = false;
};
$('#disconnect').onclick = () => {
  if (!demo) { if (!confirm('Remove your API key and saved rides from this phone?')) return; for (const k of ['key', 'cache']) localStorage.removeItem(k); }
  session++; call = data = demo = ride = rideTrace = built = null; $('#buildResult').hidden = true; $('#settingsMsg').textContent = ''; show('welcome');
};

// ---- controls ----
document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => { show(b.dataset.tab); scrollTo(0, 0); }; });
$('#goal').append(...Object.entries(GOALS).map(([value, g]) => el('option', { value, textContent: g.label })));
const prefs = store.get('prefs');
$('#minutes').value = prefs?.minutes || 60;
if (GOALS[prefs?.goal]) $('#goal').value = prefs.goal;
$('#ask').onchange = drawToday; $('#ask').onsubmit = (e) => { e.preventDefault(); drawToday(); };
$('#examples').append(...['45 min, legs tired, want threshold work', '5x4 min at 110% with 3 min rest', '10x40/20 in 45 minutes', '90 min easy endurance'].map((t) =>
  el('button', { type: 'button', textContent: t, onclick: () => { $('#text').value = t; $('#buildForm').requestSubmit(); } })));
$('#buildForm').onsubmit = (e) => {
  e.preventDefault();
  try {
    if (!$('#text').value.trim()) throw new Error('Describe the workout you want.');
    const r = parseRequest($('#text').value, ftp());
    built = r.workout; $('#scale').value = 100; $('#buildResult').hidden = false; $('#buildMsg').textContent = r.notes.join(' '); drawBuild();
  } catch (x) { $('#buildMsg').textContent = x.message; }
};
$('#scale').oninput = drawBuild;
let width = innerWidth;
addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; redraw(); } });

// ---- start ----
let seen = today();
async function background() {
  if (!call || demo) return;
  if (seen !== today()) { seen = today(); enter(); }
  if (data && Date.now() - data.syncedAt < 10 * 60e3) return;
  try { await refresh(); if (!demo && data && tab !== 'build') show(tab); }
  catch (e) { if (data) notice(`${e.message} Showing your last synced data.`); else { show('welcome'); $('#connectMsg').textContent = e.message; } }
}
const key = store.get('key');
if (key) {
  call = client(key); data = store.get('cache');
  if (data) enter(); else notice('Loading your rides…');
  background();
} else show('welcome');
document.addEventListener('visibilitychange', () => { if (!document.hidden) background(); });
if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
