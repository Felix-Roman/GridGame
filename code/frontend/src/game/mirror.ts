// =============================================================================
// mirror.ts
// Lets an admin watch a live copy of one player's screen ("View grid" in the admin console).
//
// The simulation runs in each player's own browser, so the server never knows what their screen looks
// like. While an admin is viewing a player, the server tells that player's browser "mirror_start".
// The browser then sends a "mirror_frame" every MIRROR_FRAME_MS with everything GridScreen.tsx needs,
// the server passes it on to the viewing admin(s), and the admin's browser draws it with the same
// GridScreen component, so it looks exactly like the player's screen.
//
// To keep frames small, the 3-minute chart history (180 points) is sent in full only in a KEYFRAME:
// the first frame after mirror_start, and after a restart. Every other frame carries only the new
// chart points since the last frame (normally 0 or 1).
//
// The admin's browser treats a frame as untrusted (a player could send anything), so applyFrame
// copies only the fields it knows, with the right types, and fills anything missing with defaults.
// =============================================================================
import { createSim } from './engine';
import type { HistoryPoint, SimSnapshot } from './useGridSim';
import { OPS_TAB_KEYS, type OpsTabKey, type PidGains, type ResourceState } from './types';

// How often a player's browser sends a frame while being viewed: 10 a second, the same rate the
// player's own screen redraws at
export const MIRROR_FRAME_MS = 100;
// The chart keeps 3 minutes at one point per second, MUST MATCH HISTORY_POINTS in useGridSim.ts
const HISTORY_POINTS = 180;

// Everything about the player's screen that isn't already known to the admin
// (the player list, the contracts and the security record reach admins by other events)
export type MirrorState = {
  sim: SimSnapshot;
  history: HistoryPoint[];
  score: number;
  timeSeconds: number;
  resources: ResourceState;
  autoOn: boolean;
  gains: PidGains;
  manualDial: number;
  rosterOpen: boolean;
  opsTab: OpsTabKey;
};

// One frame as it travels. Same as MirrorState, except the history is either all of it (keyframe)
// or only the new points
export type MirrorFrame = Omit<MirrorState, 'history'> & {
  keyframe: boolean;
  history: HistoryPoint[];
};

// The admin's copy of the screen: the player's name, the state, and when the last frame arrived
// (by the admin's own clock) so the view can say "no update for 5 s"
export type MirrorScreen = MirrorState & { name: string; receivedAt: number };

// ---- Player side ----

// Builds the next frame. "full" asks for a keyframe; otherwise only points newer than lastSentT go
export function buildFrame(state: MirrorState, full: boolean, lastSentT: number): MirrorFrame {
  return {
    ...state,
    keyframe: full,
    history: full ? state.history : state.history.filter((pt) => pt.t > lastSentT),
  };
}

// ---- Admin side ----

// Values that a fresh game starts with, used as the template for checking a frame
const SIM_TEMPLATE: SimSnapshot = createSim();
const RESOURCES_TEMPLATE: ResourceState = { storageUnits: 0, windUnits: 0, hydroUnits: 0, customerUnits: 0 };
const GAINS_TEMPLATE: PidGains = { main: 0, sum: 0, rat: 0 };
const POINT_TEMPLATE: HistoryPoint = {
  t: 0, hydroKw: 0, windKw: 0, purchasedKw: 0, batteryOutKw: 0, loadKw: 0,
  soldKw: 0, batteryInKw: 0, frequency: 60, rocof: 0, battery: 0,
};

// Is v a usable value of the same kind as the template value. Only plain numbers (finite), true/false
// and text are ever copied, never objects or arrays
const sameKind = (v: unknown, like: unknown) =>
  typeof v === typeof like &&
  ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' || typeof v === 'string');

// Copies every field of the template from raw when it's the same kind, otherwise keeps the template's.
// Fields that aren't in the template are dropped, so nothing unexpected reaches the screen
function shaped<T extends object>(template: T, raw: unknown): T {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out = { ...template } as Record<string, unknown>;
  for (const key of Object.keys(template)) {
    if (sameKind(src[key], out[key])) out[key] = src[key];
  }
  return out as T;
}

// A list of chart points, each checked, at most HISTORY_POINTS of them
function points(raw: unknown): HistoryPoint[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(-HISTORY_POINTS).map((pt) => shaped(POINT_TEMPLATE, pt));
}

// Merges a received frame into the admin's copy. Returns the new copy, or prev unchanged if the
// frame can't be used (not an object, or a non-keyframe for a screen we don't have yet)
export function applyFrame(prev: MirrorScreen | null, name: string, raw: unknown, now = Date.now()): MirrorScreen | null {
  if (!raw || typeof raw !== 'object') return prev;
  const f = raw as Record<string, unknown>;
  const keyframe = f.keyframe === true;
  // A different player's screen, or no screen yet: only a keyframe can start one, since a
  // normal frame doesn't carry the chart history
  const base = prev && prev.name === name ? prev : null;
  if (!base && !keyframe) return prev;

  // The simulation values. "tripped" is null in the template, so it's checked separately
  const sim = shaped(SIM_TEMPLATE, f.sim);
  const rawTripped = (f.sim as Record<string, unknown> | undefined)?.tripped;
  sim.tripped = rawTripped === 'low' || rawTripped === 'high' ? rawTripped : null;

  // Chart history: replace on a keyframe, otherwise add the new points after the ones we have
  const incoming = points(f.history);
  let history: HistoryPoint[];
  if (keyframe || !base) {
    history = incoming;
  } else {
    const lastT = base.history.length ? base.history[base.history.length - 1].t : -Infinity;
    const added = incoming.filter((pt) => pt.t > lastT);
    history = added.length ? [...base.history, ...added].slice(-HISTORY_POINTS) : base.history;
  }

  const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  return {
    name,
    receivedAt: now,
    sim,
    history,
    score: num(f.score, 0),
    timeSeconds: num(f.timeSeconds, 0),
    resources: shaped(RESOURCES_TEMPLATE, f.resources),
    autoOn: f.autoOn !== false,
    gains: shaped(GAINS_TEMPLATE, f.gains),
    manualDial: num(f.manualDial, 0),
    rosterOpen: f.rosterOpen === true,
    // Only one of the five real tab names. Anything else shows Assets, the player's starting tab
    opsTab: (OPS_TAB_KEYS as readonly string[]).includes(f.opsTab as string) ? (f.opsTab as OpsTabKey) : 'assets',
  };
}
