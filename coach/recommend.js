// The coach's decision: a fixed, readable set of rules. The first rule that matches wins.
import { build } from '../core/templates.js';
import { summary } from '../core/workout.js';
import { loadHistory, daysBetween, addDays } from '../core/metrics.js';

export const GOALS = {
  general: { label: 'General fitness', rotation: ['threshold', 'vo2', 'sweetspot'] },
  climbing: { label: 'Climbing', rotation: ['sweetspot', 'threshold', 'overunder'] },
  racing: { label: 'Racing', rotation: ['vo2', 'overunder', 'sprint'] },
  endurance: { label: 'Long rides', rotation: ['tempo', 'sweetspot'] },
};
const LABEL = { threshold: 'threshold', vo2: 'VO2 max', sweetspot: 'sweet spot', overunder: 'over-unders', sprint: 'sprints', tempo: 'tempo', endurance: 'endurance', recovery: 'recovery' };
// A ride file cannot tell over-unders from other threshold work, so they count together.
const same = (focus) => (focus === 'overunder' ? 'threshold' : focus);

/** rides: analysed rides. day: YYYY-MM-DD being planned. feel: tired | ok | fresh. */
export function recommend({ rides, day, minutes = 60, feel = 'ok', goal = 'general' }) {
  if (!GOALS[goal]) throw new Error('Unknown goal');
  if (!['tired', 'ok', 'fresh'].includes(feel)) throw new Error('Unknown feel');
  if (!(minutes >= 15 && minutes <= 300)) throw new Error('Time must be between 15 and 300 minutes');
  const past = rides.filter((r) => r.day < day);
  const history = loadHistory(past, addDays(day, -1));
  const now = history.at(-1) ?? { fitness: 0, fatigue: 0 };
  const form = now.fitness - now.fatigue;
  const weekAgo = history.at(-8);
  const ramp = weekAgo ? now.fitness - weekAgo.fitness : 0;
  const last = past.at(-1), gap = last ? daysBetween(last.day, day) : null;
  const hard = past.filter((r) => r.hard);
  const lastHard = hard.length ? daysBetween(hard.at(-1).day, day) : null;
  const hardWeek = new Set(hard.filter((r) => daysBetween(r.day, day) <= 7).map((r) => r.day)).size;
  const formText = `${form >= 0 ? '+' : '−'}${Math.abs(Math.round(form))}`;
  const newHistory = history.length < 42;

  let focus, level = 'normal';
  const why = [];
  if (feel === 'tired') {
    focus = 'recovery';
    why.push('You said you feel tired. How you feel outranks the numbers, so today is easy.');
  } else if (!past.length) {
    focus = 'endurance';
    why.push('There are no earlier rides to learn from, so this is a safe starting point.');
  } else if (gap > 10) {
    focus = 'endurance'; level = 'easy';
    why.push(`You last trained ${gap} days ago. Start back gently before any hard work.`);
  } else if (form < -25 && !newHistory) {
    focus = 'recovery';
    why.push(`Your form is ${formText}, which means a lot of built-up fatigue. Below −25 the coach always picks recovery.`);
  } else if (lastHard === 1) {
    focus = 'endurance';
    why.push(`Yesterday was a hard ${LABEL[hard.at(-1).focus] ?? ''} session. Easy riding today lets you absorb it.`.replace('  ', ' '));
  } else if (hardWeek >= 3) {
    focus = 'endurance';
    why.push(`You have had ${hardWeek} hard days in the last 7. Another would add more fatigue than fitness.`);
  } else if (ramp > 8 && !newHistory) {
    focus = 'endurance';
    why.push(`Your fitness score rose ${ramp.toFixed(1)} in a week. Above 8 the coach holds back to limit injury and burnout risk.`);
  } else {
    // Whichever type in the goal's rotation was trained longest ago.
    const ago = (f) => { const r = past.filter((x) => x.focus === same(f)).at(-1); return r ? daysBetween(r.day, day) : Infinity; };
    focus = GOALS[goal].rotation.reduce((a, b) => (ago(b) > ago(a) ? b : a));
    const n = ago(focus);
    why.push(lastHard ? `Your last hard session was ${lastHard} days ago, so you are ready for another.` : 'You have no recent hard sessions, so there is room for one.');
    why.push(`For ${GOALS[goal].label.toLowerCase()}, the next type is ${LABEL[focus]}: ${n === Infinity ? 'there is none in your rides so far' : `you last did it ${n} days ago`}.`);
    if (feel === 'fresh' && form > -10) { level = 'hard'; why.push(`You feel fresh and your form is ${formText}, so the session has extra hard work.`); }
    else if (form < -15) { level = 'easy'; why.push(`Your form is ${formText}, so there is a little less hard work than usual.`); }
  }
  if (focus === 'recovery' && minutes > 45) { why.push('Recovery rides stop helping when they get long, so this is 45 minutes.'); minutes = 45; }
  if (past.length && newHistory) why.push('You have under six weeks of rides, so fitness and form are still rough and are not used to hold you back.');

  const workout = build(focus, minutes, level), s = summary(workout);
  const after = { fitness: now.fitness + (s.tss - now.fitness) / 42, fatigue: now.fatigue + (s.tss - now.fatigue) / 7 };
  return {
    day, focus, level, why, workout,
    state: { fitness: now.fitness, fatigue: now.fatigue, form, ramp, hardWeek, lastRide: last ? { day: last.day, focus: last.focus, name: last.name } : null },
    after: { ...after, form: after.fitness - after.fatigue },
  };
}
