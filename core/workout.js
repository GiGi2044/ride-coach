// Workout model shared by every tool. Pure JS: runs in Node and in the browser.
// Power is a fraction of FTP (0.95 = 95%). Durations are seconds.
//   { type:'ramp', kind:'warmup'|'cooldown'|'ramp', duration, from, to }
//   { type:'steady', duration, power }
//   { type:'intervals', repeat, onDuration, offDuration, onPower, offPower }

export const ZONES = [
  { id: 1, name: 'Recovery', max: 0.55 },
  { id: 2, name: 'Endurance', max: 0.75 },
  { id: 3, name: 'Tempo', max: 0.9 },
  { id: 4, name: 'Threshold', max: 1.05 },
  { id: 5, name: 'VO2 max', max: 1.2 },
  { id: 6, name: 'Anaerobic', max: Infinity },
];
export const zoneOf = (p) => ZONES.find((z) => p <= z.max + 1e-9).id;

export const segDuration = (s) =>
  s.type === 'intervals' ? s.repeat * (s.onDuration + s.offDuration) : s.duration;

export function fmtTime(sec) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h) return `${h}h${m ? ` ${m}m` : ''}`;
  if (m) return s ? `${m}m ${s}s` : `${m} min`;
  return `${s}s`;
}

/** Flat list of blocks, intervals unrolled: [{start,duration,from,to}] */
export function blocks(w) {
  const out = [];
  let t = 0;
  const push = (duration, from, to, seg) => {
    if (duration > 0) out.push({ start: t, duration, from, to, seg });
    t += duration;
  };
  w.segments.forEach((s, i) => {
    if (s.type === 'ramp') push(s.duration, s.from, s.to, i);
    else if (s.type === 'steady') push(s.duration, s.power, s.power, i);
    else for (let r = 0; r < s.repeat; r++) {
      push(s.onDuration, s.onPower, s.onPower, i);
      push(s.offDuration, s.offPower, s.offPower, i);
    }
  });
  return out;
}

/** One power value per second, as a fraction of FTP. */
export function expand(w) {
  const out = [];
  for (const b of blocks(w))
    for (let i = 0; i < b.duration; i++) out.push(b.from + ((b.to - b.from) * i) / b.duration);
  return out;
}

/** Normalized power: 4th-power mean of a 30 s rolling average. */
export function normalized(series) {
  if (!series.length) return 0;
  if (series.length < 30) return series.reduce((a, b) => a + b, 0) / series.length;
  let sum = 0, acc = 0, n = 0;
  for (let i = 0; i < series.length; i++) {
    sum += series[i];
    if (i >= 30) sum -= series[i - 30];
    if (i >= 29) { acc += (sum / 30) ** 4; n++; }
  }
  return (acc / n) ** 0.25;
}

export function summary(w) {
  const s = expand(w), intensity = normalized(s);
  return {
    duration: s.length,
    if: intensity,
    tss: (s.length / 3600) * intensity ** 2 * 100,
    work: s.filter((p) => p > 0.84).length,
  };
}

export const scale = (w, k) => ({
  ...w,
  segments: w.segments.map((s) => {
    const c = { ...s };
    for (const key of ['from', 'to', 'power', 'onPower', 'offPower'])
      if (key in c) c[key] = Math.round(c[key] * k * 1000) / 1000;
    return c;
  }),
});

export function describe(s, ftp) {
  const p = (x) => `${Math.round(x * 100)}%${ftp ? ` (${Math.round(x * ftp)} W)` : ''}`;
  if (s.type === 'ramp') {
    const n = { warmup: 'Warm-up', cooldown: 'Cool-down', ramp: 'Ramp' }[s.kind];
    return `${n}: ${fmtTime(s.duration)}, ${p(s.from)} to ${p(s.to)}`;
  }
  if (s.type === 'steady') return `Steady: ${fmtTime(s.duration)} at ${p(s.power)}`;
  return `${s.repeat} × ${fmtTime(s.onDuration)} at ${p(s.onPower)}` +
    (s.offDuration ? `, ${fmtTime(s.offDuration)} at ${p(s.offPower)} between` : '');
}

/** Rejects anything unsafe or that Zwift could not load. Returns the workout. */
export function validate(w) {
  const bad = (m) => { throw new Error(`Invalid workout: ${m}`); };
  if (!w || typeof w.name !== 'string' || !w.name.trim()) bad('missing name');
  if (!Array.isArray(w.segments) || !w.segments.length || w.segments.length > 200) bad('needs 1-200 segments');
  const dur = (d, min = 1) => Number.isInteger(d) && d >= min && d <= 6 * 3600;
  const pow = (p) => Number.isFinite(p) && p >= 0.2 && p <= 2.5;
  for (const s of w.segments) {
    if (s.type === 'ramp') {
      if (!['warmup', 'cooldown', 'ramp'].includes(s.kind)) bad('unknown ramp kind');
      if (!dur(s.duration) || !pow(s.from) || !pow(s.to)) bad('ramp out of range');
    } else if (s.type === 'steady') {
      if (!dur(s.duration) || !pow(s.power)) bad('steady block out of range');
    } else if (s.type === 'intervals') {
      if (!Number.isInteger(s.repeat) || s.repeat < 1 || s.repeat > 100) bad('repeat out of range');
      if (!dur(s.onDuration) || !dur(s.offDuration, 0) || !pow(s.onPower) || !pow(s.offPower)) bad('interval out of range');
    } else bad(`unknown segment type ${s.type}`);
  }
  if (w.segments.reduce((a, s) => a + segDuration(s), 0) > 8 * 3600) bad('longer than 8 hours');
  return w;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/** Zwift .zwo file. For warm-up, cool-down and ramp, PowerLow is the START power. */
export function toZwo(w) {
  validate(w);
  const n = (x) => String(Math.round(x * 1000) / 1000);
  const tag = { warmup: 'Warmup', cooldown: 'Cooldown', ramp: 'Ramp' };
  const lines = w.segments.map((s) => {
    if (s.type === 'ramp')
      return `<${tag[s.kind]} Duration="${s.duration}" PowerLow="${n(s.from)}" PowerHigh="${n(s.to)}"/>`;
    if (s.type === 'steady') return `<SteadyState Duration="${s.duration}" Power="${n(s.power)}"/>`;
    return `<IntervalsT Repeat="${s.repeat}" OnDuration="${s.onDuration}" OffDuration="${s.offDuration}" OnPower="${n(s.onPower)}" OffPower="${n(s.offPower)}"/>`;
  });
  return `<workout_file>
  <author>Zwift tools</author>
  <name>${esc(w.name)}</name>
  <description>${esc(w.description)}</description>
  <sportType>bike</sportType>
  <tags/>
  <workout>
${lines.map((l) => `    ${l}`).join('\n')}
  </workout>
</workout_file>
`;
}

export const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'workout';
