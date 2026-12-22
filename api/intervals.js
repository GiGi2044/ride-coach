// Intervals.icu client. Calls go straight from the phone to intervals.icu; nothing passes through another server.
import { CURVE, addDays } from '../core/metrics.js';
import { toZwo, slug, summary } from '../core/workout.js';

const BASE = 'https://intervals.icu/api/v1';
const RIDES = new Set(['Ride', 'VirtualRide', 'GravelRide', 'MountainBikeRide', 'TrackRide', 'Cyclocross', 'EBikeRide', 'EMountainBikeRide']);
const FIELDS = 'id,start_date_local,type,name,moving_time,distance,average_heartrate,icu_average_watts,icu_weighted_avg_watts,icu_training_load,icu_intensity,icu_zone_times';

export function client(key) {
  const auth = `Basic ${btoa(`API_KEY:${key}`)}`;
  return async function call(path, { method = 'GET', body } = {}) {
    let res;
    try {
      res = await fetch(BASE + path, { method, cache: 'no-store', signal: AbortSignal.timeout(30000),
        headers: { authorization: auth, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
    } catch { throw Object.assign(new Error('Could not reach Intervals.icu. Check your internet connection.'), { code: 'offline' }); }
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error('Intervals.icu did not accept this API key.'), { code: 'auth' });
    if (res.status === 429) throw new Error(`Intervals.icu is limiting requests. Try again in ${Math.ceil((+res.headers.get('retry-after') || 60) / 60)} min.`);
    if (!res.ok) throw new Error(`Intervals.icu returned an error (${res.status}).`);
    return res.json();
  };
}

/** What a ride trained, from Intervals.icu's time in zones (Z4 threshold, Z5+ VO2 max and above, SS sweet spot). */
export function focusFromZones(zones, intensity) {
  const t = Object.fromEntries((zones ?? []).map((z) => [z.id, z.secs ?? 0])), above = (t.Z5 ?? 0) + (t.Z6 ?? 0) + (t.Z7 ?? 0);
  let focus = intensity == null ? null : intensity < 0.58 ? 'recovery' : intensity < 0.76 ? 'endurance' : 'tempo';
  if ((t.Z7 ?? 0) >= 60) focus = 'sprint';
  if ((t.SS ?? 0) >= 900) focus = 'sweetspot';
  if ((t.Z4 ?? 0) >= 720 && (t.Z4 ?? 0) > (t.SS ?? 0)) focus = 'threshold';
  if (above >= 480) focus = 'vo2';
  return { focus, hard: ['sweetspot', 'threshold', 'vo2', 'sprint'].includes(focus) || intensity > 0.88 };
}

export function toActivity(a, curve = {}) {
  const ride = RIDES.has(a.type), intensity = a.icu_intensity == null ? null : a.icu_intensity / 100; // the API gives percent
  const kind = ride ? focusFromZones(a.icu_zone_times, intensity) : { focus: null, hard: intensity > 0.88 };
  return { id: a.id, start: a.start_date_local, day: a.start_date_local.slice(0, 10), name: a.name ?? a.type, ride, duration: a.moving_time ?? 0,
    avgPower: a.icu_average_watts ?? null, np: a.icu_weighted_avg_watts ?? null, avgHr: a.average_heartrate ? Math.round(a.average_heartrate) : null,
    tss: a.icu_training_load ?? null, curve, ...kind };
}

export async function sync(call, today) {
  const oldest = addDays(today, -180);
  const [sports, links, acts, curves, planned] = await Promise.all([
    call('/athlete/0/sport-settings'), call('/athlete/0/connections'),
    call(`/athlete/0/activities?oldest=${oldest}&newest=${addDays(today, 1)}&fields=${FIELDS}`),
    call(`/athlete/0/activity-power-curves?oldest=${addDays(today, -90)}&newest=${today}&type=Ride&secs=${CURVE.join(',')}`),
    listPlanned(call, today),
  ]);
  const s = sports.find((x) => x.types?.includes('VirtualRide')) ?? sports.find((x) => x.types?.includes('Ride'));
  const byId = Object.fromEntries((curves.curves ?? []).map((c) => [c.id,
    Object.fromEntries(curves.secs.map((d, i) => [d, c.watts?.[i]]).filter(([d, w]) => CURVE.includes(d) && w > 0))]));
  // Activities that came from Strava are returned without usable data: Strava does not allow it.
  const usable = acts.filter((a) => a.type && a.start_date_local);
  return {
    ftp: s?.indoor_ftp || s?.ftp || null, zwift: Boolean(links.zwift_connected), hidden: acts.length - usable.length,
    activities: usable.map((a) => toActivity(a, byId[a.id])).sort((a, b) => a.start.localeCompare(b.start)),
    planned, syncedAt: Date.now(),
  };
}

const TAG = 'zwift-coach';
export async function listPlanned(call, today) {
  const events = await call(`/athlete/0/events?oldest=${today}&newest=${addDays(today, 13)}&category=WORKOUT`);
  return events.map((e) => ({ id: e.id, day: e.start_date_local.slice(0, 10), name: e.name, duration: e.moving_time ?? null,
    mine: Boolean(e.external_id?.startsWith(TAG)), error: e.push_errors?.find((x) => /zwift/i.test(x.service ?? ''))?.message ?? null }));
}

const base64 = (text) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
/** The uid is fixed per phone and day, so sending again replaces our workout instead of adding a second one. */
export async function plan(call, w, day, device) {
  const [event] = await call('/athlete/0/events/bulk?upsert=false&upsertOnUid=true&updatePlanApplied=false', { method: 'POST', body: [{
    category: 'WORKOUT', type: 'Ride', indoor: true, start_date_local: `${day}T00:00:00`, name: w.name,
    uid: `${TAG}-${device}-${day}`, external_id: `${TAG}-${day}`, filename: `${slug(w.name)}.zwo`, file_contents_base64: base64(toZwo(w)),
  }] });
  if (!event?.id) throw new Error('Intervals.icu did not confirm the workout. Check your calendar there.');
  const want = summary(w).duration;
  return { lengthOk: event.moving_time == null || Math.abs(event.moving_time - want) <= 60, got: event.moving_time };
}
export const unplan = (call, id) => call('/athlete/0/events/bulk-delete', { method: 'PUT', body: [{ id }] });

/** Ten-second averages of power and heart rate. */
export async function trace(call, id) {
  const streams = await call(`/activity/${encodeURIComponent(id)}/streams?types=watts,heartrate`), step = 10;
  const avg = (type) => {
    const d = streams.find((s) => s.type === type)?.data;
    if (!Array.isArray(d) || !d.some((v) => v != null)) return null;
    return Array.from({ length: Math.floor(d.length / step) }, (_, i) => {
      const v = d.slice(i * step, (i + 1) * step).filter((x) => x != null);
      return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
    });
  };
  return { step, power: avg('watts'), hr: avg('heartrate') };
}
