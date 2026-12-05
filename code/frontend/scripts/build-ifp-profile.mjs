// =============================================================================
// build-ifp-profile.mjs
// Turns the raw Idaho Falls Power log into src/game/data/ifPowerProfile.ts,
// the profile engine.ts plays back to drive load, hydro and wind.
//
//   node scripts/build-ifp-profile.mjs <path/to/IFPowerData> [out.ts]
//
// Input rows (newest first in the original file, any order is fine):
//   Date Time, upperhydro, cityhydro, lowerhydro, defuncthydro1, defuncthydro2,
//   GemStatehydro, IdahoFallsLoad (all MW), riverflow (ft^3/min),
//   windspeed (MPH), temperature (F), humidity (%)
//
// What it does, in order:
//   1. Parse and sort by time.
//   2. Remove one-sample load glitches (e.g. 105 -> 31.7 -> 105 MW): a sample that
//      jumps more than SPIKE_MW away from BOTH neighbours while the neighbours
//      agree with each other is replaced by their average. Multi-sample dips
//      (like the 40-minute drop on 2013-03-18) are kept as real events.
//   3. Resample onto an exact 10-minute grid. Short gaps (<= 2 h, e.g. the
//      missing hour around every midnight) are linearly interpolated; long gaps
//      (the two ~14 h holes in April) copy the same time from the day before.
//   4. Hydro = sum of the six hydro columns. Load and hydro are divided by their
//      own mean, so 1.000 = an average moment. Wind stays in MPH.
//   5. Write integers to keep the file small: load and hydro in thousandths
//      (1000 = average), wind in tenths of a MPH.
//
// =============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STEP_MIN = 10;
const SPIKE_MW = 15;
const MAX_INTERP_GAP_MIN = 120;

const [, , input, outArg] = process.argv;
if (!input) {
  console.error('usage: node scripts/build-ifp-profile.mjs <IFPowerData> [out.ts]');
  process.exit(1);
}
const here = path.dirname(fileURLToPath(import.meta.url)); // works on Windows too
const out = outArg ?? path.resolve(here, '../src/game/data/ifPowerProfile.ts');

// Wall-clock minutes since 1970, treating the logged time as if it were UTC.
// That keeps time-of-day exact without any time zone or DST conversion cause that would be a pain to write.
function toMinute(stamp) {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(stamp.trim());
  if (!m) return NaN;
  const [, y, mo, d, h, mi, s] = m.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s) / 60000;
}

// 1. Parse
const rows = [];
let skipped = 0;
for (const line of fs.readFileSync(input, 'utf8').split(/\r?\n/)) {
  const p = line.split(',');
  if (p.length !== 12) { if (line.trim()) skipped++; continue; }
  const t = toMinute(p[0]);
  const v = p.slice(1).map(Number);
  if (!Number.isFinite(t) || v.some((x) => !Number.isFinite(x))) { skipped++; continue; }
  rows.push({ t, hydro: v[0] + v[1] + v[2] + v[3] + v[4] + v[5], load: v[6], wind: Math.max(0, v[8]) });
}
rows.sort((a, b) => a.t - b.t);
if (rows.length < 3) throw new Error('Not enough rows in ' + input);

// 2. Despike load
let despiked = 0;
for (let i = 1; i < rows.length - 1; i++) {
  const a = rows[i - 1].load, b = rows[i].load, c = rows[i + 1].load;
  if (Math.abs(b - a) > SPIKE_MW && Math.abs(b - c) > SPIKE_MW && Math.abs(a - c) < SPIKE_MW) {
    rows[i].load = (a + c) / 2;
    despiked++;
  }
}

// 3. Resample
const start = Math.floor(rows[0].t / STEP_MIN) * STEP_MIN;
const n = Math.floor((rows[rows.length - 1].t - start) / STEP_MIN) + 1;
const load = new Array(n), hydro = new Array(n), wind = new Array(n), filled = new Array(n).fill(false);
let j = 0, copied = 0;
for (let i = 0; i < n; i++) {
  const t = start + i * STEP_MIN;
  while (j < rows.length - 2 && rows[j + 1].t <= t) j++;
  const a = rows[j], b = rows[Math.min(j + 1, rows.length - 1)];
  const gap = b.t - a.t;
  if (t <= a.t || gap <= 0) { load[i] = a.load; hydro[i] = a.hydro; wind[i] = a.wind; continue; }
  if (gap <= MAX_INTERP_GAP_MIN || i < 144) {
    const f = Math.min(1, (t - a.t) / gap);
    load[i] = a.load + (b.load - a.load) * f;
    hydro[i] = a.hydro + (b.hydro - a.hydro) * f;
    wind[i] = a.wind + (b.wind - a.wind) * f;
  } else {
    filled[i] = true;
  }
}
for (let i = 0; i < n; i++) {
  if (!filled[i]) continue;
  const k = i - 144; // same time yesterday (144 x 10 min = 24 h)
  load[i] = load[k]; hydro[i] = hydro[k]; wind[i] = wind[k];
  copied++;
}

// 4. Normalize
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const loadMean = mean(load), hydroMean = mean(hydro), windMean = mean(wind);

// 5. Write
const ints = (a, k) => a.map((x) => Math.round(x * k));
const wrap = (a) => {
  const lines = [];
  for (let i = 0; i < a.length; i += 36) lines.push('    ' + a.slice(i, i + 36).join(','));
  return lines.join(',\n');
};
const first = new Date(start * 60000).toISOString().slice(0, 16).replace('T', ' ');
const last = new Date((start + (n - 1) * STEP_MIN) * 60000).toISOString().slice(0, 16).replace('T', ' ');
const src = `// =============================================================================
// ifPowerProfile.ts  (GENERATED by scripts/build-ifp-profile.mjs, do not edit by hand)
// Idaho Falls Power, ${first} to ${last}, every ${STEP_MIN} minutes (${n} samples).
// load and hydro: thousandths of their own mean (1000 = average moment)
//   load mean ${loadMean.toFixed(2)} MW, hydro mean ${hydroMean.toFixed(2)} MW (sum of all hydro plants)
// windMph: tenths of a MPH (mean ${windMean.toFixed(2)} MPH)
// Cleaning: ${despiked} one-sample load glitches removed, ${copied} samples in long gaps copied from the day before.
// =============================================================================
import type { Profile } from '../engine';

export const IF_POWER_PROFILE: Profile = {
  source: 'Idaho Falls Power ${first.slice(0, 10)} to ${last.slice(0, 10)}',
  startMinute: ${start},
  stepMinutes: ${STEP_MIN},
  load: [
${wrap(ints(load.map((x) => x / loadMean), 1000))}
  ],
  hydro: [
${wrap(ints(hydro.map((x) => x / hydroMean), 1000))}
  ],
  windMph: [
${wrap(ints(wind, 10))}
  ],
};
`;
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, src.replace(/\n/g, '\r\n'));
console.log(`rows ${rows.length} (skipped ${skipped}), grid ${n} x ${STEP_MIN} min from ${first} to ${last}`);
console.log(`despiked ${despiked}, copied-from-yesterday ${copied}`);
console.log(`means: load ${loadMean.toFixed(2)} MW, hydro ${hydroMean.toFixed(2)} MW, wind ${windMean.toFixed(2)} MPH`);
console.log(`wrote ${out} (${(fs.statSync(out).size / 1024).toFixed(0)} KB)`);
