// engine.ts
// Each LabVIEW slide is one pure function below using the same variable names and being made in pure TypeScript with no React
//
// Slide "Control Law Calc Details" -> controlLaw()
// Slide "Details of Battery Calc" -> batteryCalc()
// Slide "Details of the Swing Equation"-> swingEquation()
// Slide "Scoring Metric" -> scoringMetric()
// Slide "Simulation Engine Loops" -> stepSim() (runs the two loops)
//
// useGridSim.ts calls stepSim() once per physics step so about 100 times a second
//
// two loops to match the LabVIEW slide diagram
//   Control loop  every CONTROL_DT = 100 ms : control law -> Command_u
//   Physics loop  every PHYSICS_DT =  10 ms : data -> battery -> power balance -> swing equation -> metric
// The control law only runs every 10th physics step and its output is held in between like a real digital controller I think, this should be verified
//
// THE MATH  (Δt = PHYSICS_DT, T = CONTROL_DT, ω_set = 2π·60 rad/s)
//   Control law, every T (k = control step)
//     e[k]  = ω_set − ω                                       rad/s
//     Σ[k]  = Σ[k−1] + e[k]·T                                 rad, the phase error. Always accumulates, also in manual mode and when the dial is pinned
//     ė[k]  = (e[k] − e[k−1]) / T
//     u[k]  = clamp(Kp·e[k] + Kd·ė[k] + Ki·Σ[k], −u_max, +u_max)
//     Command_u = u[k] + Stux_bias
//   Battery, every Δt
//     R' = R − Command_u·Δt/60                                kWh (the /60 is from the LabVIEW code)
//     R' ≤ 0      -> Control = 0, R' = 0                      (empty: no discharge)
//     R' > R_max  -> Control = 0, R' = R_max, burn = −Command_u    (full: dump the charge power)
//   Power balance, every Δt
//     Pa = P_hydro + P_wind + P_bought − P_sold − P_load + Control − burn      kW, + = excess generation
//   Swing equation, every Δt
//     ω' = ω + Pa·Δt / (J·ω)                                  Pa in W, J in kg·m², ω in rad/s
//     f' = ω' / 2π,   φ' = φ + ((ω + ω')/2 − ω_set)·Δt,   ROCOF = (f' − f)/Δt
//   Scoring metric, every Δt (0 = bad, 1 = perfect)
//     e_f = |60 − ω/2π|                                       Hz
//     m_in = (max(0, e_f − 0.1)·2)² + max(0, (|u[k−1] − u[k]| − 25)/25)²
//     metric = 0.6·exp(−m_in/5) + 0.4·exp(−|φ|/50)
//   Data (Idaho Falls Power 2013, one data minute per real second)
//     P_load  = customers · 400 kW · (1 + 1%·minutes played) · L(t)/L(0)
//     P_hydro = units · 45 kW · H(t)/H(0)
//     P_wind  = turbines · 30 kW · clamp(v(t)/10 mph + gust, 0, 1)
//   Security tab attacks (NOT in the LabVIEW slides; set by an admin, see backend/src/security.ts)
//     P_load  += extra load                                    kW
//     P_hydro, P_wind scaled by (G − cut)/G,  G = P_hydro + P_wind   so the plants put in "cut" kW less (never below 0)
//
// Every number in SIM is a tuning value for the whole program so change them here only when the program is off

import type { PidGains, ResourceState } from './types';
import { IF_POWER_PROFILE } from './data/ifPowerProfile';

export const SIM = {
  // Loop timing (Slide "Simulation Engine Loops")
  PHYSICS_DT: 0.01, // s, swing equation + battery loop (LabVIEW deltaT_s)
  CONTROL_DT: 0.1, // s, control law loop (LabVIEW timed loop, Period = 100 ms)

  // Frequency
  F0: 60, // nominal frequency in Hz
  F_TRIP_LOW: 58,
  F_TRIP_HIGH: 62,

  // Energy and the game clock (Slide "Details of Battery Calc")
  // LabVIEW: Res_out = Reserve - Control_in*delta_T/60. Dividing kW·s by 60 gives kWh
  // if every real second counts as one game minute, so the clock and the market use the same 60 interval
  BATTERY_DIVISOR: 60,
  // these values are based on the frontend/data/IFPowerData to feedback real data instead of flat constants, this is harder on the program then the original flat values but can be done.
  START_DAY: 0, // day of the data the game starts on (0 = 2013-03-04)
  START_HOUR: 11, // and the time of day

  // Generation
  HYDRO_KW: 45, // each hydro unit at the start of the game, then follows the IF hydro data (river flow)
  // Moment of inertia per hydro unit, kg·m². Electrical equivalent: the pole count is folded in,
  // as the swing equation slide says. ½·J·ω² = ½·12.7·377² ≈ 900 kJ per unit, about 5x a real
  // unit this size on purpose, so the needle moves slowly enough for people to react
  HYDRO_J: 12.7,
  WIND_RATED_KW: 30, // each turbine at full output
  WIND_RATED_MPH: 10, // output is proportional to the measured wind speed, full output at this speed
  WIND_GUST_TAU: 3, // s, fast gusts on top of the 10-minute data
  WIND_GUST_STD: 0.04, // fraction of rated

  // Load
  CUSTOMER_KW: 400, // each customer at the start of the game, then follows the IF load curve
  LOAD_GROWTH_PER_MIN: 0.00, // +% demand per real minute played, set to zero currently but 0.01 would be 1%. Added for inital testing but left in after refactor.
  CUSTOMER_RAMP_S: 10, // a new customer connects over 10 s (no sudden shock)

  // Battery and control
  DIAL_MAX_KW: 1000, // max_u: the dial and the controller output go -1000..1000 kW
  START_BATTERY_KWH: 500,
  LEVEL_GOOD_LOW: 0.2, // Level_good when 20% < stored < 80% of capacity
  LEVEL_GOOD_HIGH: 0.8,

  // Scoring metric (Slide "Scoring Metric")
  METRIC_FREQ_DEADBAND_HZ: 0.1, // no penalty within 0.1 Hz of 60
  METRIC_FREQ_SCALE: 2, // (max(0, error - 0.1)*2)**2
  METRIC_THRASH_DEADBAND_KW: 25, // no penalty for command changes up to 25 kW per control step
  METRIC_THRASH_SCALE_KW: 25,
  METRIC_INNER_SCALE: 5, // exp(-inner_met/5)
  METRIC_PHASE_SCALE_RAD: 50, // exp(-abs(phase_err)/50)
  METRIC_FREQ_WEIGHT: 0.6, // 0.6 for frequency and thrashing, 0.4 for phase

  // Money
  INCOME_PER_CUSTOMER: 10, // $ per second per customer
} as const;

// ω_set: nominal frequency in rad/s
export const W_SET = 2 * Math.PI * SIM.F0;
// kWh moved by 1 kW for 1 real second (= 1/60, from the battery calc)
export const KWH_PER_KW_SECOND = 1 / SIM.BATTERY_DIVISOR;
// Game seconds per real second (60: one game minute per real second, a game day is 24 real minutes)
export const GAME_SECONDS_PER_SECOND = 3600 / SIM.BATTERY_DIVISOR;
// The control law runs once every this many physics steps (10)
const CONTROL_EVERY = Math.round(SIM.CONTROL_DT / SIM.PHYSICS_DT);

export type TripReason = 'low' | 'high';


// Idaho Falls Power data
// A recorded profile, built by scripts/build-ifp-profile.mjs
export interface Profile {
  source: string;
  startMinute: number; // wall-clock minute of sample 0 (minutes since 1970, logged local time read as UTC)
  stepMinutes: number; // minutes between samples
  load: readonly number[]; // thousandths of its own mean
  hydro: readonly number[]; // thousandths of its own mean
  windMph: readonly number[]; // tenths of a MPH
}

export interface ProfileSample {
  load: number; // relative to the dataset mean (1 = average)
  hydro: number; // relative to the dataset mean
  windMph: number;
}

const PROFILE = IF_POWER_PROFILE;
const PROFILE_MINUTES = PROFILE.load.length * PROFILE.stepMinutes;
const wrapMinute = (m: number) => ((m % PROFILE_MINUTES) + PROFILE_MINUTES) % PROFILE_MINUTES;

// The data at "minute" minutes after sample 0, linearly interpolated. Loops back to the start at the end.
export function sampleProfile(p: Profile, minute: number): ProfileSample {
  const n = p.load.length;
  const x = minute / p.stepMinutes;
  const i0 = ((Math.floor(x) % n) + n) % n;
  const i1 = (i0 + 1) % n;
  const f = x - Math.floor(x);
  const lerp = (a: readonly number[]) => a[i0] + (a[i1] - a[i0]) * f;
  return { load: lerp(p.load) / 1000, hydro: lerp(p.hydro) / 1000, windMph: lerp(p.windMph) / 10 };
}

// One turbine's output, as a fraction of rated, for a wind speed (before gusts)
const windFraction = (mph: number) => Math.min(1, Math.max(0, mph / SIM.WIND_RATED_MPH));

// A turbine's average output over the whole dataset (shown in the shop)
export const AVERAGE_WIND_KW =
  (SIM.WIND_RATED_KW * PROFILE.windMph.reduce((sum, v) => sum + windFraction(v / 10), 0)) / PROFILE.windMph.length;


// The four LabVIEW blocks
// Slide "Control Law Calc Details". Error is in rad/s
//   w_in      measured frequency, rad/s
//   delta_T   control period, s
//   error_k1  error from the last control step
//   error_sum accumulated error up to the last step (the approximate phase error, rad)
//   max_u     limit of the actuator (the battery dial), kW
export function controlLaw(
  w_in: number,
  gains: PidGains,
  delta_T: number,
  error_k1: number,
  error_sum: number,
  max_u: number,
) {
  const P_gain = gains.main;
  const I_gain = gains.sum;
  const D_gain = gains.rat;
  const error = W_SET - w_in; // deviation from 60 Hz, rad/s
  const new_err_sum = error_sum + error * delta_T; // integrate the error, never clamped
  const error_diff = (error - error_k1) / delta_T; // rate of change of the error
  const Control = Math.max(-max_u, Math.min(max_u, error * P_gain + error_diff * D_gain + new_err_sum * I_gain));
  return { error, new_err_sum, Control };
}

// Slide "Details of Battery Calc". Positive Control_in discharges (adds power to the grid)
// Reserve is stored energy now in kWh      
// res_max is capacity in kWh
// Control_in is commanded power in kW          
// delta_T is physics step in seconds
// Returns Res_out which is stored energy after the step
// Control is what the battery actually does
// burn is power dumped because the battery is full, it is still taken from the grid
// blink (battery is following the command) and Level_good (between 20% and 80%).
export function batteryCalc(Reserve: number, res_max: number, Control_in: number, delta_T: number) {
  let burn = 0;
  let Control: number;
  let blink: boolean;
  let Res_out = Reserve - (Control_in * delta_T) / SIM.BATTERY_DIVISOR; // subtract from the reserve
  // Reserve available: let the output follow the command, otherwise zero
  if (Res_out > 0) {
    Control = Control_in;
    blink = true;
  } else {
    Control = 0;
    Res_out = 0; // limit the reserve low level to 0
    blink = false;
  }
  // Over the max stop charging and burn the power instead of raising the frequency
  if (Res_out > res_max) {
    Res_out = res_max;
    Control = 0;
    blink = true;
    burn = -Control_in;
  }
  const Level_good = Res_out < SIM.LEVEL_GOOD_HIGH * res_max && Res_out > SIM.LEVEL_GOOD_LOW * res_max;
  return { Res_out, Control, burn, blink, Level_good };
}

// Slide "Details of the Swing Equation".
// delta_T is each physics step in seconds      
// Pa_kW power imbalance in kW
// w_in is the current frequency now in rad/s     
// J is the total moment of inertia which is calcualted as kg·m²
// phi_in is the phase now in rad           
// w_set is the nominal frequency in rad/s
// Kinetic energy is (1/2)·J·ω², so a power Pa changes it by Pa·Δt and the frequency by Pa·Δt/(J·ω)
// The current ω (w_in) is in the denominator calculated from J
export function swingEquation(delta_T: number, Pa_kW: number, w_in: number, J: number, phi_in: number, w_set = W_SET) {
  const Pa = Pa_kW * 1000; // kW -> W, so J can stay in kg·m²
  const w_out = w_in + (Pa * delta_T) / (J * w_in);
  const f_out = w_out / (2 * Math.PI); // convert to Hz for display
  const phi_out = ((w_in + w_out) / 2 - w_set) * delta_T + phi_in;
  return { w_out, f_out, phi_out };
}

// Slide "Scoring Metric". The player quality metric the physics loop computes, 0 (bad) to 1 (perfect),
// from frequency error, "thrashing" of the battery command, and phase error.
// w_in is the frequency now in rad/s         
// Control is the battery command now (Command_u) in kW
// last_u is the previous command in kW     
// phase_err is the accumulated phase in rad
// The slide's comment says the error is "in radians", but its formula (and this one) gives Hz.
// The slide also wires delta_T in, but only its commented-out lines used it.
export function scoringMetric(w_in: number, Control: number, last_u: number, phase_err: number) {
  const error = Math.abs(SIM.F0 - w_in / (2 * Math.PI)); // deviation from 60 Hz, in Hz
  let inner_met = (Math.max(0, error - SIM.METRIC_FREQ_DEADBAND_HZ) * SIM.METRIC_FREQ_SCALE) ** 2;
  inner_met =
    inner_met + Math.max(0, (Math.abs(last_u - Control) - SIM.METRIC_THRASH_DEADBAND_KW) / SIM.METRIC_THRASH_SCALE_KW) ** 2;
  const w = SIM.METRIC_FREQ_WEIGHT;
  const metric =
    w * Math.min(Math.exp(-inner_met / SIM.METRIC_INNER_SCALE), 1) +
    (1 - w) * Math.min(1, Math.exp(-Math.abs(phase_err) / SIM.METRIC_PHASE_SCALE_RAD));
  return { error, inner_met, metric };
}

// State
export interface SimState {
  step: number; // physics steps since the (re)start
  t: number; // real seconds since the (re)start (= step · PHYSICS_DT)

  // Data clock
  dataMinute0: number; // where in the data the game started (minutes after sample 0)
  clockMinute: number; // wall-clock minute of the data right now, for the time-of-day display
  loadRef: number; // data values at the start; output is scaled relative to these
  hydroRef: number;

  // Swing equation
  omega: number; // ω, rad/s
  phase: number; // φ, rad, accumulated phase versus a perfect 60 Hz
  frequency: number; // f, Hz
  rocof: number; // df/dt over the last physics step, Hz/s

  // Control law
  error: number; // e from the last control step, rad/s (error_k1 next time)
  errorSum: number; // Σ e·T, rad
  command: number; // Command_u, kW (+ = discharge, − = charge). The dial shows this
  lastCommand: number; // Command_u from the control step before (last_u), kW

  // Battery
  battery: number; // stored energy, kWh
  batteryKw: number; // battery power as the grid sees it: Control − burn (+ out, − in)
  burnKw: number; // charging power dumped because the battery is full
  batteryActive: boolean; // LabVIEW blink: the battery is following the command
  levelGood: boolean; // LabVIEW Level_good: 20%–80% full

  // Generation and load in the last step, kW
  hydroKw: number;
  windKw: number;
  windMph: number;
  loadKw: number; // customers only
  purchasedKw: number;
  soldKw: number;
  imbalanceKw: number; // Pa
  inertia: number; // J, kg·m²
  customersOnline: number; // connected customers; moves toward the owned count at 1 per CUSTOMER_RAMP_S
  gust: number; // fast wind gusts, fraction of rated

  // Scoring metric
  freqError: number; // |60 − f|, Hz (LabVIEW freq_err)
  innerMetric: number; // LabVIEW inner_met: the penalty before exp()
  metric: number; // 0..1, 1 = perfect (LabVIEW metric)

  // Running totals, kWh
  deliveredKwh: number; // energy your customers used
  wastedKwh: number; // energy burned because the battery was full

  tripped: TripReason | null;
}

export interface SimInputs {
  resources: ResourceState;
  autoOn: boolean;
  gains: PidGains;
  manualDial: number; // used when automatic control is off
  purchasedKw: number; // from active market contracts you bought
  soldKw: number; // from active market contracts you sold
  biasKw?: number; // LabVIEW Stux_bias: added to the controller output (for the future Security tab)
  // Security tab attacks from an admin (not in the slides). Missing = 0
  extraLoadKw?: number; // added to the load
  generationCutKw?: number; // taken off what hydro + wind put in
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

// Normal (bell-curve) random number with mean 0 and std 1
function gaussian(rand: () => number): number {
  const u = Math.max(rand(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

// Ornstein–Uhlenbeck step: a value that wanders randomly but is pulled back to
// "mean". tau = how quickly it is pulled back, std = how far it typically wanders
function wander(x: number, mean: number, tau: number, std: number, dt: number, rand: () => number) {
  const sigma = std * Math.sqrt(2 / tau);
  return x + ((mean - x) / tau) * dt + sigma * Math.sqrt(dt) * gaussian(rand);
}

// Data minute (after sample 0) at real time t
const dataMinuteAt = (s: SimState, t: number) => wrapMinute(s.dataMinute0 + (t * GAME_SECONDS_PER_SECOND) / 60);

// "11:00 AM, Mar 4" for a wall-clock minute from the data
export function formatTimeOfDay(clockMinute: number): string {
  const d = new Date(Math.floor(clockMinute) * 60000);
  const hh = d.getUTCHours();
  const mm = d.getUTCMinutes();
  const month = d.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${((hh + 11) % 12) + 1}:${mm.toString().padStart(2, '0')} ${hh < 12 ? 'AM' : 'PM'}, ${month} ${d.getUTCDate()}`;
}

// Total moment of inertia, kg·m². Only the hydro units are synchronous machines.
export function inertiaOf(resources: ResourceState): number {
  return Math.max(0, resources.hydroUnits) * SIM.HYDRO_J;
}

// How fast frequency changes (Hz/s) for an imbalance at 60 Hz: the swing equation divided by 2π
export function rocofFor(imbalanceKw: number, J: number): number {
  return J > 0 ? (imbalanceKw * 1000) / (J * W_SET) / (2 * Math.PI) : Infinity;
}

// Energy in a market contract: power x duration, on the same /60 as the battery
export function contractEnergyKwh(powerKw: number, durationS: number) {
  return powerKw * durationS * KWH_PER_KW_SECOND;
}

// Running it/main()
export function createSim(startDay: number = SIM.START_DAY, startHour: number = SIM.START_HOUR): SimState {
  const minuteOfDay0 = ((PROFILE.startMinute % 1440) + 1440) % 1440;
  const dataMinute0 = wrapMinute(startDay * 1440 + startHour * 60 - minuteOfDay0);
  const ref = sampleProfile(PROFILE, dataMinute0);
  return { step: 0, t: 0, dataMinute0, clockMinute: PROFILE.startMinute + dataMinute0, loadRef: ref.load, hydroRef: ref.hydro, omega: W_SET, phase: 0, frequency: SIM.F0, rocof: 0, error: 0, errorSum: 0, command: 0, lastCommand: 0, battery: SIM.START_BATTERY_KWH, batteryKw: 0, burnKw: 0, batteryActive: true, levelGood: true, hydroKw: 0, windKw: 0, windMph: ref.windMph, loadKw: 0, purchasedKw: 0, soldKw: 0, imbalanceKw: 0, inertia: 0, customersOnline: 0, gust: 0, freqError: 0, innerMetric: 0, metric: 1, deliveredKwh: 0, wastedKwh: 0, tripped: null, };
}

// Advances the simulation by one physics step (SIM.PHYSICS_DT). Mutates and returns s.
// The control law runs on every CONTROL_EVERY-th step; its Command_u is held in between.
export function stepSim(s: SimState, inp: SimInputs, rand: () => number = Math.random): SimState {
  if (s.tripped) return s;
  const { resources } = inp;
  const dt = SIM.PHYSICS_DT;

  // Control loop (every CONTROL_DT)
  if (s.step % CONTROL_EVERY === 0) {
    const c = controlLaw(s.omega, inp.gains, SIM.CONTROL_DT, s.error, s.errorSum, SIM.DIAL_MAX_KW);
    // The error and its sum keep updating in manual mode too, so they're current when auto comes back on
    s.error = c.error;
    s.errorSum = c.new_err_sum;
    const u = inp.autoOn ? c.Control : clamp(inp.manualDial, -SIM.DIAL_MAX_KW, SIM.DIAL_MAX_KW);
    s.lastCommand = s.command; // last_u for the scoring metric
    s.command = u + (inp.biasKw ?? 0); // Command_u = Control + Stux_bias
  }

  // Physics loop (every PHYSICS_DT)
  // Generation and load from the Idaho Falls data
  const d = sampleProfile(PROFILE, dataMinuteAt(s, s.t));
  s.hydroKw = Math.max(0, resources.hydroUnits) * SIM.HYDRO_KW * (d.hydro / s.hydroRef);
  s.gust = wander(s.gust, 0, SIM.WIND_GUST_TAU, SIM.WIND_GUST_STD, dt, rand);
  s.windMph = d.windMph;
  s.windKw = Math.max(0, resources.windUnits) * SIM.WIND_RATED_KW * clamp(windFraction(d.windMph) + s.gust, 0, 1);
  // Generation-cut attack: both plants give up the same share, so together they put in "cut" kW less
  const ownGen = s.hydroKw + s.windKw;
  const cut = clamp(inp.generationCutKw ?? 0, 0, ownGen);
  if (cut > 0) {
    const keep = (ownGen - cut) / ownGen;
    s.hydroKw *= keep;
    s.windKw *= keep;
  }
  // Customers you own at the start are connected already; new ones connect over CUSTOMER_RAMP_S
  if (s.step === 0) s.customersOnline = resources.customerUnits;
  const maxMove = dt / SIM.CUSTOMER_RAMP_S;
  s.customersOnline += clamp(resources.customerUnits - s.customersOnline, -maxMove, maxMove);
  const growth = 1 + SIM.LOAD_GROWTH_PER_MIN * (s.t / 60);
  const customerLoadKw = s.customersOnline * SIM.CUSTOMER_KW * growth * (d.load / s.loadRef);
  // Extra-load attack on top of the customers' demand
  s.loadKw = customerLoadKw + Math.max(0, inp.extraLoadKw ?? 0);
  s.purchasedKw = Math.max(0, inp.purchasedKw);
  s.soldKw = Math.max(0, inp.soldKw);

  // Battery carries out Command_u within what it can do
  const b = batteryCalc(s.battery, Math.max(0, resources.storageUnits), s.command, dt);
  s.battery = b.Res_out;
  s.batteryKw = b.Control - b.burn;
  s.burnKw = b.burn;
  s.batteryActive = b.blink;
  s.levelGood = b.Level_good;

  // Power balance: one signed sum, + = more generation than load
  s.imbalanceKw = s.hydroKw + s.windKw + s.purchasedKw - s.soldKw - s.loadKw + s.batteryKw;

  // Swing equation
  s.inertia = inertiaOf(resources);
  const J = Math.max(s.inertia, 1e-3); // no hydro means no inertia: the frequency runs away and trips at once
  const w = swingEquation(dt, s.imbalanceKw, s.omega, J, s.phase);
  s.rocof = (w.f_out - s.frequency) / dt;
  s.omega = w.w_out;
  s.frequency = w.f_out;
  s.phase = w.phi_out;

  // Scoring metric
  // last_u and Command_u both hold for the whole control period, so a big change of command is penalized for that whole 0.1 s, not just one 10 ms step
  const m = scoringMetric(s.omega, s.command, s.lastCommand, s.phase);
  s.freqError = m.error;
  s.innerMetric = m.inner_met;
  s.metric = m.metric;

  // Totals and the clock
  s.deliveredKwh += customerLoadKw * dt * KWH_PER_KW_SECOND; // only what customers used, not the attack's extra load
  s.wastedKwh += s.burnKw * dt * KWH_PER_KW_SECOND;
  s.step += 1;
  s.t = s.step * dt;
  s.clockMinute = PROFILE.startMinute + dataMinuteAt(s, s.t);

  // Protection relays, outside 58–62 Hz the grid trips
  if (s.frequency < SIM.F_TRIP_LOW) s.tripped = 'low';
  else if (s.frequency > SIM.F_TRIP_HIGH) s.tripped = 'high';
  return s;
}
