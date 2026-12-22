// Offline understanding of a workout request. Handles explicit intervals
// ("5x4 min at 110% with 3 min rest", "8 x 40/20") and plain goals ("45 min, legs tired, threshold").
import { build } from './templates.js';
import { validate, segDuration } from './workout.js';

const UNIT = '(seconds?|secs?|s|minutes?|mins?|m|\'|")';
const secs = (n, u) => Math.round(parseFloat(n) * (u && /^(s|")/i.test(u) ? 1 : 60));

const FOCUS_WORDS = [
  ['overunder', /over[\s-]*unders?/], ['vo2', /vo2|v02|maximal|anaerobic|short (and )?hard/],
  ['sprint', /sprint|neuromuscular/], ['sweetspot', /sweet[\s-]*spot|\bsst\b/],
  ['threshold', /threshold|\bftp\b|climb|\bz(one )?4\b/], ['tempo', /tempo|\bz(one )?3\b/],
  ['recovery', /recover|\bspin\b|very easy|\bz(one )?1\b/],
  ['endurance', /endurance|\bbase\b|long ride|steady|aerobic|\beasy\b|\bz(one )?2\b/],
];
const FOCUS_POWER = { overunder: 1, vo2: 1.15, sprint: 1.8, sweetspot: 0.9, threshold: 0.98, tempo: 0.82, recovery: 0.5, endurance: 0.68 };

export function parseRequest(text, ftp) {
  let t = ` ${String(text).toLowerCase()} `;
  const notes = [];

  // explicit intervals
  let iv = null;
  const target = `(?:\\s*(?:at|@)\\s*(\\d+(?:\\.\\d+)?)\\s*(%|w(?:atts?)?\\b))?`;
  const micro = t.match(new RegExp(`(\\d+)\\s*[x×*]\\s*(\\d+)\\s*/\\s*(\\d+)(?:\\s*(?:s|secs?|seconds)\\b)?${target}`));
  const plain = t.match(new RegExp(`(\\d+)\\s*[x×*]\\s*(\\d+(?:\\.\\d+)?)\\s*${UNIT}?(?![a-z0-9])${target}`));
  const m = micro || plain;
  if (m) {
    iv = micro
      ? { repeat: +m[1], on: +m[2], off: +m[3], val: m[4], unit: m[5] }
      : { repeat: +m[1], on: secs(m[2], m[3]), off: null, val: m[4], unit: m[5] };
    t = t.replace(m[0], ' ');
    const r = t.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*${UNIT}\\s*(?:of\\s+)?(?:rest|recovery|recoveries|easy|off|between)\\b`))
      || t.match(new RegExp(`(?:rest|recovery|recoveries)\\s*(?:of|:)?\\s*(\\d+(?:\\.\\d+)?)\\s*${UNIT}`));
    if (r && iv.off == null) iv.off = secs(r[1], r[2]);
    if (r) t = t.replace(r[0], ' ');
  }

  // total time
  let minutes = 0;
  const h = t.match(/(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)(?![a-z])\s*(?:and\s*)?(?:(\d+)(?!\s*%))?/);
  if (h) { minutes = parseFloat(h[1]) * 60 + (h[2] ? +h[2] : 0); }
  else if (/half an hour/.test(t)) minutes = 30;
  else if (/\ban hour and a half\b/.test(t)) minutes = 90;
  else if (/\b(an|one) hour\b/.test(t)) minutes = 60;
  else { const mm = t.match(/(\d+)\s*(?:-\s*)?(?:minutes?|mins?|m)\b/); if (mm) minutes = +mm[1]; }

  // how the rider feels
  const tiredWords = /tired|fatigued|heavy|sore|cooked|exhausted|not (feeling )?(very |too )?fresh|bad sleep|slept badly/;
  const notTired = /not (feeling )?(too |very |at all )?(tired|sore|fatigued)/.test(t);
  const level = !notTired && tiredWords.test(t) ? 'easy' : /\bfresh\b|feeling (good|great|strong)|\bhard\b|brutal/.test(t) ? 'hard' : 'normal';
  if (level === 'easy') notes.push('You said you are tired, so there is less hard work and slightly lower power.');
  if (level === 'hard') notes.push('You asked for hard or feel fresh, so there is more hard work.');

  const found = FOCUS_WORDS.find(([, re]) => re.test(t));
  let focus = found?.[0];

  if (iv) {
    let power;
    if (iv.val) power = iv.unit === '%' ? iv.val / 100 : iv.val / ftp;
    else if (focus) power = FOCUS_POWER[focus];
    else {
      power = iv.on <= 30 ? 1.5 : iv.on <= 60 ? 1.25 : iv.on <= 300 ? 1.12 : iv.on <= 900 ? 0.98 : 0.88;
      notes.push(`No target given, so I used ${Math.round(power * 100)}% of FTP, typical for that interval length.`);
    }
    if (iv.off == null) {
      iv.off = iv.on <= 60 ? iv.on : power > 1.05 ? iv.on : Math.min(300, Math.max(120, Math.round(iv.on / 180) * 60));
      notes.push(`No rest given, so I used ${iv.off < 60 ? iv.off + ' s' : +(iv.off / 60).toFixed(1) + ' min'}.`);
    }
    const set = { type: 'intervals', repeat: iv.repeat, onDuration: iv.on, offDuration: iv.off, onPower: Math.round(power * 1000) / 1000, offPower: 0.5 };
    let warm = 600, cool = 300;
    const mid = [];
    if (minutes) {
      const spare = Math.round(minutes * 60) - segDuration(set);
      if (spare < 480) notes.push(`Those intervals do not fit in ${minutes} min with a warm-up, so the workout is longer.`), (warm = 300), (cool = 180);
      else {
        warm = Math.min(900, Math.round((spare * 0.6) / 60) * 60);
        cool = Math.min(600, spare - warm);
        if (spare - warm - cool > 0) mid.push({ type: 'steady', duration: spare - warm - cool, power: 0.65 });
      }
    }
    const label = iv.on % 60 ? `${iv.on} s` : `${iv.on / 60} min`;
    return { engine: 'offline', notes, workout: validate({
      name: `${iv.repeat} x ${label} at ${Math.round(power * 100)}%`,
      description: String(text).trim(),
      focus: focus ?? null,
      segments: [{ type: 'ramp', kind: 'warmup', duration: warm, from: 0.45, to: 0.75 }, set, ...mid,
        { type: 'ramp', kind: 'cooldown', duration: cool, from: 0.6, to: 0.4 }],
    }) };
  }

  if (!focus) {
    focus = level === 'easy' ? 'endurance' : 'sweetspot';
    notes.push(`No training type recognised, so I chose ${focus === 'endurance' ? 'endurance' : 'sweet spot'}.`);
  }
  if (!minutes) { minutes = 60; notes.push('No length given, so I used 60 minutes.'); }
  if (minutes < 15 || minutes > 300) notes.push('Length adjusted to stay between 15 minutes and 5 hours.');
  return { engine: 'offline', notes, workout: validate(build(focus, minutes, level)) };
}
