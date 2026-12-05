// =============================================================================
// security.ts
// Admin attacks on a player's grid, and the security coverage players buy to fight them.
// The server is the referee here too, the same way market.ts is for contracts
//
// An admin (an account with role "admin", see makeAdmin.ts) watches a game and can attack one grid at a time:
//   doubleCosts      everything in the Assets shop costs twice as much
//   extraLoadKw      this many kW is added to the grid's load
//   generationCutKw  this many kW is taken off the power the grid's hydro and wind put in
// The attacks stay until the player stops them, the admin removes them, or the grid trips and is restarted.
//
// A player buys coverage in 15 minute blocks for $5,000 each. Buying again adds another 15 minutes
// While covered they can see whether they are under attack and stop it with one button
// Without coverage the attack still works, they just aren't told about it
//
// Records are kept per player NAME inside a game, not per connection, so refreshing the page
// doesn't clear an attack or lose coverage that was paid for
// =============================================================================

// What coverage costs and how long one purchase lasts. MUST MATCH frontend/src/game/types.ts
export const SECURITY_PRICE = 5000;
export const SECURITY_BLOCK_MS = 15 * 60 * 1000;

// The biggest value an admin can enter for the two kW attacks
export const ATTACK_MAX_KW = 100_000;

// The attacks on one grid. 0 / false means that attack is off
export interface Attacks {
  doubleCosts: boolean;
  extraLoadKw: number;
  generationCutKw: number;
}

// The three kinds of attack an admin can set
export type AttackKind = 'doubleCosts' | 'extraLoad' | 'generationCut';

// Everything the server remembers about one player's security
export interface SecurityRecord {
  // Server time (ms) when coverage runs out. 0 = never bought
  coveredUntil: number;
  // What is being done to their grid right now
  attacks: Attacks;
}

// One game's records. The key is the player's name in lower case
export type Security = Map<string, SecurityRecord>;

// A fresh, empty set of attacks
export const noAttacks = (): Attacks => ({ doubleCosts: false, extraLoadKw: 0, generationCutKw: 0 });

// Makes an empty records map, games.ts calls this when a game is created
export const newSecurity = (): Security => new Map();

// The record for a player, created the first time it's needed
export function recordFor(sec: Security, name: string): SecurityRecord {
  const key = name.toLowerCase();
  let r = sec.get(key);
  if (!r) {
    r = { coveredUntil: 0, attacks: noAttacks() };
    sec.set(key, r);
  }
  return r;
}

// Does this record have coverage right now
export const isCovered = (r: SecurityRecord, now = Date.now()) => r.coveredUntil > now;

// Is any attack switched on
export const isAttacked = (a: Attacks) => a.doubleCosts || a.extraLoadKw > 0 || a.generationCutKw > 0;

// Adds one 15 minute block. If coverage already runs, the new block starts when it ends
// Returns the new end time. Taking the money is gameSocket.ts's job
export function addCoverage(r: SecurityRecord, now = Date.now()): number {
  r.coveredUntil = Math.max(now, r.coveredUntil) + SECURITY_BLOCK_MS;
  return r.coveredUntil;
}

// What setAttack returns
export type AttackResult = { ok: true } | { ok: false; error: string };

// An admin switches one attack on, changes it, or switches it off
// doubleCosts takes value true/false, the two kW attacks take a number (0 switches it off)
export function setAttack(r: SecurityRecord, kind: unknown, value: unknown): AttackResult {
  if (kind === 'doubleCosts') {
    if (typeof value !== 'boolean') return { ok: false, error: 'Double costs must be on or off.' };
    r.attacks.doubleCosts = value;
    return { ok: true };
  }
  if (kind === 'extraLoad' || kind === 'generationCut') {
    // A real number between 0 and the maximum, rounded to 0.1 kW
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > ATTACK_MAX_KW) {
      return { ok: false, error: `Enter 0 to ${ATTACK_MAX_KW.toLocaleString('en-US')} kW.` };
    }
    const kw = Math.round(value * 10) / 10;
    if (kind === 'extraLoad') r.attacks.extraLoadKw = kw;
    else r.attacks.generationCutKw = kw;
    return { ok: true };
  }
  return { ok: false, error: 'Unknown attack.' };
}

// Switches every attack off. Returns true if there was anything to switch off
export function clearAttacks(r: SecurityRecord): boolean {
  const had = isAttacked(r.attacks);
  r.attacks = noAttacks();
  return had;
}

// What a player's own browser receives. The browser needs the attacks to run its simulation,
// but the Security tab only SHOWS them while the player is covered
export const playerView = (r: SecurityRecord) => ({
  coveredUntil: r.coveredUntil,
  attacks: { ...r.attacks },
  serverNow: Date.now(),
});
