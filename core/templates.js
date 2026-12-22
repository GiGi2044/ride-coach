// Builds a workout of an exact length for a training focus.
// level: 'easy' (tired), 'normal', 'hard' (fresh). It changes the volume of hard work and trims power.
const min = 60;

// on = candidate rep lengths (min), rest (min), cap = max minutes of hard work per level
const SETS = {
  tempo:     { name: 'Tempo',       on: [10, 12, 15, 20], rest: 4, off: 0.6,  power: 0.82, cap: [30, 45, 80] },
  sweetspot: { name: 'Sweet spot',  on: [8, 10, 12, 15, 20], rest: 4, off: 0.55, power: 0.9,  cap: [24, 45, 60] },
  threshold: { name: 'Threshold',   on: [5, 6, 8, 10, 12], rest: 4, off: 0.55, power: 0.98, cap: [18, 32, 40] },
  overunder: { name: 'Over-unders', on: [6, 9, 12], rest: 5, off: 0.5, power: 1,    cap: [18, 27, 36] },
  vo2:       { name: 'VO2 max',     on: [2, 3, 4], rest: 3, off: 0.5,  power: 1.15, cap: [9, 15, 20] },
  sprint:    { name: 'Sprints',     on: [0.25], rest: 3.75, off: 0.55, power: 1.8, cap: [1.5, 2, 2.5] },
};
export const FOCUSES = ['recovery', 'endurance', ...Object.keys(SETS)];
const LEVELS = ['easy', 'normal', 'hard'];

export function build(focus, minutes, level = 'normal') {
  if (!FOCUSES.includes(focus)) throw new Error(`Unknown focus: ${focus}`);
  minutes = Math.round(Math.min(300, Math.max(15, minutes)));
  const total = minutes * min, L = Math.max(0, LEVELS.indexOf(level));
  const warm = Math.round(Math.min(12, Math.max(4, minutes * 0.17))) * min;
  const cool = Math.round(Math.min(10, Math.max(3, minutes * 0.1))) * min;
  let left = total - warm - cool;
  const ramp = (kind, duration, from, to) => ({ type: 'ramp', kind, duration, from, to });
  const steady = (duration, power) => ({ type: 'steady', duration, power });

  if (focus === 'recovery')
    return { name: `Recovery spin ${minutes} min`, description: 'Very easy. Keep it conversational the whole way.', focus,
      segments: [ramp('warmup', warm, 0.4, 0.5), steady(left, 0.52), ramp('cooldown', cool, 0.5, 0.4)] };
  if (focus === 'endurance') {
    const p = [0.62, 0.67, 0.7][L];
    const n = Math.max(1, Math.round(left / (15 * min))), segs = [];
    for (let i = 0; i < n; i++) {
      const d = (Math.floor(((i + 1) * left) / min / n) - Math.floor((i * left) / min / n)) * min; // whole minutes
      segs.push(steady(d, i % 2 ? p + 0.04 : p));
    }
    return { name: `Endurance ${minutes} min`, description: 'Steady aerobic riding with gentle changes of pace.', focus,
      segments: [ramp('warmup', warm, 0.45, p), ...segs, ramp('cooldown', cool, p, 0.45)] };
  }

  const c = SETS[focus], power = Math.round(c.power * [0.96, 1, 1.01][L] * 1000) / 1000;
  // Choose the rep length giving the most hard work within the time and the cap; longer reps win ties.
  let best = { work: 0, reps: 1, on: c.on[0] };
  for (const on of c.on) {
    const reps = Math.floor(Math.min(left / min / (on + c.rest), c.cap[L] / on));
    if (reps >= 1 && reps * on >= best.work) best = { work: reps * on, reps, on };
  }
  if (!best.work && focus === 'overunder') return build('threshold', minutes, level); // too short for a full over-under
  if (!best.work) best.on = Math.max(1, left / min - c.rest);
  const on = Math.round(best.on * min), off = c.rest * min, { reps } = best;
  const set = [];
  if (focus === 'overunder') {
    for (let r = 0; r < reps; r++) {
      set.push({ type: 'intervals', repeat: on / 180, onDuration: 120, offDuration: 60, onPower: power * 0.95, offPower: power * 1.05 });
      set.push(steady(off, c.off));
    }
  } else set.push({ type: 'intervals', repeat: reps, onDuration: on, offDuration: off, onPower: power, offPower: c.off });
  left -= reps * (on + off);

  // Spare time: short amounts lengthen the cool-down, longer ones become endurance riding.
  let coolExtra = 0;
  const filler = [];
  if (left >= 5 * min) filler.push(steady(left, 0.65)); else coolExtra = left;
  const label = on < 60 ? `${on} s` : `${on / 60} min`;
  return {
    name: `${c.name} ${reps} x ${label}`,
    description: `${c.name}: ${reps} x ${label} with ${c.rest < 1 ? c.rest * 60 + ' s' : c.rest + ' min'} easy between. ${minutes} minutes in total.`,
    focus,
    segments: [ramp('warmup', warm, 0.45, 0.75), ...set, ...filler, ramp('cooldown', cool + coolExtra, 0.6, 0.4)],
  };
}
