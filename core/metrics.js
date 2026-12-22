// Training maths: power curve, load per ride, fitness / fatigue / form.
import { normalized } from './workout.js';

export const CURVE = [5, 10, 15, 30, 60, 120, 180, 300, 480, 600, 1200, 1800, 2700, 3600, 5400, 7200];

/** Best average power for each duration in CURVE. */
export function powerCurve(power) {
  const sum = [0];
  for (const p of power) sum.push(sum[sum.length - 1] + p);
  const out = {};
  for (const d of CURVE) {
    if (d > power.length) break;
    let best = 0;
    for (let i = d; i < sum.length; i++) best = Math.max(best, sum[i] - sum[i - d]);
    out[d] = Math.round(best / d);
  }
  return out;
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
export const localDay = (d) => {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};
export const addDays = (day, n) => {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/** What a ride actually trained, from time spent at each intensity (15 s smoothed). */
export function classify(power, ftp, intensity) {
  const t = { sweet: 0, thr: 0, vo2: 0, sprint: 0 };
  let s = 0;
  power.forEach((p, i) => {
    s += p;
    if (i >= 15) s -= power[i - 15];
    const x = s / Math.min(i + 1, 15) / ftp;
    if (x > 1.5) t.sprint++; else if (x > 1.06) t.vo2++; else if (x > 0.94) t.thr++; else if (x > 0.84) t.sweet++;
  });
  let focus = intensity < 0.58 ? 'recovery' : intensity < 0.76 ? 'endurance' : 'tempo';
  if (t.sprint >= 30) focus = 'sprint';
  if (t.sweet + t.thr >= 900) focus = 'sweetspot';
  if (t.thr >= 720 && t.thr > t.sweet) focus = 'threshold';
  if (t.vo2 >= 420) focus = 'vo2';
  return { focus, hard: ['sweetspot', 'threshold', 'vo2', 'sprint'].includes(focus) || intensity > 0.88 };
}

export function analyse(ride, ftp) {
  const base = {
    start: ride.start.toISOString(), day: localDay(ride.start), name: ride.name, duration: ride.duration, distance: ride.distance,
    avgHr: ride.hr ? Math.round(mean(ride.hr.filter((x) => x != null))) : null,
  };
  if (!ride.power) return { ...base, hasPower: false, tss: null, focus: null, hard: false, curve: {} };
  const np = normalized(ride.power), intensity = np / ftp;
  return {
    ...base, hasPower: true,
    avgPower: Math.round(mean(ride.power)), np: Math.round(np), if: intensity,
    tss: (ride.duration / 3600) * intensity ** 2 * 100,
    curve: powerCurve(ride.power),
    ...classify(ride.power, ftp, intensity),
  };
}

/** Best of several rides at every duration. */
export function bestCurve(rides) {
  const out = {};
  for (const r of rides) for (const [d, w] of Object.entries(r.curve)) if (!(out[d] >= w)) out[d] = w;
  return out;
}

/** 95% of the best 20 minutes in the last 90 days. A floor: it only sees efforts you actually made. */
export function estimateFtp(rides, asOf) {
  const best = bestCurve(rides.filter((r) => { const n = daysBetween(r.day, asOf); return n >= 0 && n <= 90; }))[1200];
  return best ? Math.round(best * 0.95) : null;
}

/** Daily load up to and including `until`. form = yesterday's fitness minus yesterday's fatigue. */
export function loadHistory(rides, until) {
  const used = rides.filter((r) => r.tss != null && r.day <= until);
  if (!used.length) return [];
  const byDay = {};
  for (const r of used) byDay[r.day] = (byDay[r.day] ?? 0) + r.tss;
  let day = Object.keys(byDay).sort()[0], ctl = 0, atl = 0;
  const out = [];
  for (; day <= until; day = addDays(day, 1)) {
    const tss = byDay[day] ?? 0, form = ctl - atl;
    ctl += (tss - ctl) / 42;
    atl += (tss - atl) / 7;
    out.push({ day, tss, fitness: ctl, fatigue: atl, form });
  }
  return out;
}
