// Small SVG charts and DOM helpers for the browser.
import { blocks, zoneOf, ZONES, fmtTime, toZwo, slug, summary, describe } from './workout.js';

export const $ = (s) => document.querySelector(s);
export function el(tag, props = {}, ...kids) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
}
function svg(tag, attrs = {}, text) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
}
export async function api(url, body) {
  const res = await fetch(url, body === undefined ? {} : body instanceof Blob
    ? { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } }
    : { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
export function legend(items) {
  return el('div', { className: 'legend' }, ...items.map(([name, color, line]) => {
    const i = el('i', { className: line ? 'line' : '' });
    i.style.background = color;
    return el('span', {}, i, name);
  }));
}
export const stats = (items) => el('div', { className: 'stats' }, ...items.map(([label, value]) => el('div', {}, el('b', { textContent: value }), el('span', { textContent: label }))));

function frame(host, height, label) {
  host.replaceChildren();
  host.classList.add('chart');
  const W = Math.max(280, host.clientWidth), s = svg('svg', { viewBox: `0 0 ${W} ${height}`, height, role: 'img', 'aria-label': label });
  const tip = el('div', { className: 'tip', hidden: true });
  host.append(s, tip);
  const showTip = (x, y, lines) => {
    tip.replaceChildren(...lines.map(([v, l]) => el('div', {}, el('b', { textContent: v }), ' ', el('span', { textContent: l }))));
    tip.hidden = false;
    tip.style.left = `${Math.max(0, Math.min(W - tip.offsetWidth, x + 12))}px`;
    tip.style.top = `${Math.max(0, y)}px`;
  };
  return { s, W, showTip, hide: () => { tip.hidden = true; } };
}
const niceStep = (max, n = 4) => { const raw = max / n, p = 10 ** Math.floor(Math.log10(raw)); return [1, 2, 2.5, 5, 10].map((k) => k * p).find((x) => x >= raw); };

/** Workout profile, coloured by zone. Height carries the same information as colour. */
export function workoutChart(host, w, ftp) {
  const H = 230, L = 44, R = 8, T = 12, B = 26, bs = blocks(w), total = bs.at(-1).start + bs.at(-1).duration;
  const { s, W, showTip, hide } = frame(host, H, `Power profile of ${w.name}`);
  const top = Math.max(1.2, ...bs.map((b) => Math.max(b.from, b.to))) * 1.05;
  const x = (t) => L + (t / total) * (W - L - R), y = (p) => H - B - (p / top) * (H - T - B);
  const step = top > 1.6 ? 0.5 : 0.25;
  for (let p = 0; p <= top; p += step) {
    s.append(svg('line', { x1: L, x2: W - R, y1: y(p), y2: y(p), stroke: 'var(--grid)' }));
    s.append(svg('text', { x: L - 8, y: y(p) + 4, 'text-anchor': 'end' }, `${Math.round(p * 100)}%`));
  }
  const tm = [300, 600, 900, 1800, 3600].find((k) => total / k <= Math.min(9, W / 70)) ?? 3600;
  for (let t = 0; t <= total; t += tm) s.append(svg('text', { x: x(t), y: H - 6, 'text-anchor': !t ? 'start' : x(t) > W - 30 ? 'end' : 'middle' }, `${t / 60} min`));
  for (const b of bs) {
    const x0 = x(b.start), x1 = Math.max(x0 + 0.8, x(b.start + b.duration) - (x(b.duration) - L > 6 ? 2 : 0.5));
    const g = svg('polygon', { points: `${x0},${y(0)} ${x0},${y(b.from)} ${x1},${y(b.to)} ${x1},${y(0)}`, fill: `var(--z${zoneOf((b.from + b.to) / 2)})` });
    const power = b.from === b.to ? `${Math.round(b.from * ftp)} W` : `${Math.round(b.from * ftp)} to ${Math.round(b.to * ftp)} W`;
    g.addEventListener('pointermove', (e) => { g.style.opacity = 0.8; showTip(e.clientX - host.getBoundingClientRect().left, 4, [[power, ZONES[zoneOf((b.from + b.to) / 2) - 1].name], [fmtTime(b.duration), `from ${fmtTime(b.start)}`]]); });
    g.addEventListener('pointerleave', () => { g.style.opacity = 1; hide(); });
    s.append(g);
  }
  s.append(svg('line', { x1: L, x2: W - R, y1: y(1), y2: y(1), stroke: 'var(--ink2)', 'stroke-width': 1.5, 'stroke-dasharray': '6 4' }));
  s.append(svg('text', { x: W - R, y: y(1) - 5, 'text-anchor': 'end' }, `FTP ${ftp} W`));
}
export const zoneLegend = (w) => {
  const used = new Set(blocks(w).map((b) => zoneOf((b.from + b.to) / 2)));
  return legend(ZONES.filter((z) => used.has(z.id)).map((z) => [z.name, `var(--z${z.id})`]));
};

/** Lines on one axis. series: [{name,color,values,area}], shared x positions 0..1, crosshair readout. */
export function lineChart(host, { series, xs, ticks, label, fmtX, unit = '', height = 230, min = 0 }) {
  const L = 44, R = 12, T = 12, B = 26, H = height, { s, W, showTip, hide } = frame(host, H, label);
  const all = series.flatMap((q) => q.values.filter((v) => v != null)), step = niceStep(Math.max(1, Math.max(...all) - min));
  const lo = Math.floor(min / step) * step, top = Math.max(lo + step, Math.ceil(Math.max(...all) / step) * step);
  const x = (f) => L + f * (W - L - R), y = (v) => H - B - ((v - lo) / (top - lo)) * (H - T - B);
  for (let v = lo; v <= top + 1e-9; v += step) {
    s.append(svg('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--grid)' }));
    s.append(svg('text', { x: L - 8, y: y(v) + 4, 'text-anchor': 'end' }, +v.toFixed(1)));
  }
  let lastX = -99;
  for (const [f, t] of ticks) if (x(f) - lastX > 52) { lastX = x(f) + (f < 0.03 ? 22 : 0); // the first label is left-aligned, so it needs more room
    s.append(svg('text', { x: x(f), y: H - 6, 'text-anchor': f < 0.03 ? 'start' : f > 0.97 ? 'end' : 'middle' }, t)); }
  for (const q of series) {
    let d = '', pen = false;
    q.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(xs[i]).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
    if (q.area) s.append(svg('path', { d: `${d}L${x(xs.at(-1))},${y(lo)}L${x(xs[0])},${y(lo)}Z`, fill: q.color, opacity: 0.1 }));
    s.append(svg('path', { d, fill: 'none', stroke: q.color, 'stroke-width': q.thin ? 1.2 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  }
  const hair = svg('line', { y1: T, y2: H - B, stroke: 'var(--axis)', visibility: 'hidden' });
  const hit = svg('rect', { x: L, y: T, width: W - L - R, height: H - T - B, fill: 'transparent' });
  s.append(hair, hit);
  hit.addEventListener('pointermove', (e) => {
    const px = e.clientX - host.getBoundingClientRect().left;
    let i = 0;
    xs.forEach((f, k) => { if (Math.abs(x(f) - px) < Math.abs(x(xs[i]) - px)) i = k; });
    hair.setAttribute('x1', x(xs[i])); hair.setAttribute('x2', x(xs[i])); hair.setAttribute('visibility', 'visible');
    showTip(x(xs[i]), 4, [[fmtX(i), ''], ...series.filter((q) => q.values[i] != null).map((q) => [`${Math.round(q.values[i])}${unit}`, q.name])]);
  });
  hit.addEventListener('pointerleave', () => { hide(); hair.setAttribute('visibility', 'hidden'); });
}

/** Workout card used by every tool. action: { label, run(workout) -> message }. Returns a redraw function. */
export function workoutCard(host, w, ftp, { download = true, action = null } = {}) {
  const chart = el('div'), s = summary(w), msg = el('p', { className: 'msg sub', role: 'status' });
  const down = download ? el('button', { className: action ? '' : 'primary', textContent: 'Download .zwo', onclick: () => {
    const a = el('a', { href: URL.createObjectURL(new Blob([toZwo(w)], { type: 'application/xml' })), download: `${slug(w.name)}.zwo` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    msg.textContent = 'Downloaded. Put it in Documents/Zwift/Workouts/<your rider ID> and restart Zwift.';
  } }) : null;
  const act = action ? el('button', { className: 'primary', textContent: action.label, onclick: async () => {
    act.disabled = true;
    try { msg.textContent = await action.run(w); } catch (e) { msg.textContent = e.message; }
    act.disabled = false;
  } }) : null;
  host.replaceChildren(el('h2', { textContent: w.name }), el('p', { className: 'sub', textContent: w.description }),
    stats([['Duration', fmtTime(s.duration)], ['Training load', Math.round(s.tss)], ['Intensity', `${Math.round(s.if * 100)}%`], ['Hard work', fmtTime(s.work)]]),
    chart, zoneLegend(w), el('ul', { className: 'notes' }, ...w.segments.map((x) => el('li', { textContent: describe(x, ftp) }))),
    el('div', { className: 'row' }, act, down), msg);
  const draw = () => workoutChart(chart, w, ftp);
  draw();
  return draw;
}
export const saveLocal = (on) => (on ? { label: 'Save to Zwift', run: async (workout) => `Saved to ${(await api('/api/save', { workout })).file}. Restart Zwift to see it.` } : null);
