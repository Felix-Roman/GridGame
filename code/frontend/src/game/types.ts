// =============================================================================
// Shared game types, These match the PlayerState shape in backend/src/games.ts
//
// the frequency limits (58 / 60 / 62 Hz), defined once so every file uses the same numbers
// helper function turning a frequency into "Stable"/"Drifting", and formatting time and money for display
// Keeping these in one place means changing, say, the "Drifting" threshold here updates the gauge
// =============================================================================

// The three automatic-control settings
export type PidGains = {
  main: number; // Kp
  sum: number;  // Ki
  rat: number;  // Kd
};

// One player as the server broadcasts them in "room_players" (shown in the player list)
export type PlayerData = {
  // Their socket connection id which is unique per tab, Used as the React key in the list
  id: string;
  // Display name
  username: string;
  guest?: boolean;
  // Their money
  score: number;
  // How long they've been playing, in seconds
  timeSeconds: number;
  // Energy in their battery 
  battery: number;
  // Their grid frequency
  frequency: number;
  // Their automatic-control settings
  pid: PidGains;
  batteryCapacity?: number; // that player's battery size
  tripped?: boolean; // their grid has tripped
};

// One power contract on the Market tab (matches Contract in backend/src/market.ts).
// A contract is always in exactly one of these five states ("|" means "or"). Any other text is a compile error.
//   open = waiting for a buyer, active = running, done = ran its full time,
//   ended = stopped early because the buyer's or seller's grid failed (no refund), cancelled = withdrawn before anyone bought it
export type ContractStatus = 'open' | 'active' | 'done' | 'ended' | 'cancelled';
// The contract itself, as the server sends it.
export type Contract = {
  // Short random id; the Buy and Cancel buttons send it back to the server.
  id: string;
  // Seller's name.
  seller: string;
  // Buyer's name, or null while nobody has bought it. ("string | null" = one or the other.)
  buyer: string | null;
  // Power in kW, and how long it runs in real seconds.
  powerKw: number;
  durationS: number;
  // The full price the seller asked for, and that price per kWh (worked out by the server, only for display).
  totalPrice: number;
  pricePerKwh: number;
  // Where it is in its life.
  status: ContractStatus;
  endsAt: number | null; // server clock in miliseconds
  // Why it ended early or was withdrawn by the server, like "Michael's grid failed". null otherwise
  endedReason: string | null;
};

// What the "Offer a contract" form sends to the server (checked again in backend/src/market.ts makeOffer)
export type OfferInput = {
  // Power in kW, delivered every second the contract runs
  powerKw: number;
  // How long it runs, in real seconds (20 s to 15 min)
  durationS: number;
  // The full price in dollars ($0 to $1,000,000), paid all at once when someone buys it
  totalPrice: number;
};

// ---- Security tab (matches backend/src/security.ts) ----

// What one 15 minute block of security coverage costs, and how long it lasts. MUST MATCH backend/src/security.ts
export const SECURITY_PRICE = 5000;
export const SECURITY_BLOCK_S = 15 * 60;

// The attacks an admin can switch on against one grid. 0 / false = off
export type Attacks = {
  // Everything in the Assets shop costs twice as much
  doubleCosts: boolean;
  // This many kW added to the grid's load
  extraLoadKw: number;
  // This many kW taken off what the grid's hydro and wind put in
  generationCutKw: number;
};
// The three kinds, as the admin console sends them
export type AttackKind = 'doubleCosts' | 'extraLoad' | 'generationCut';
// No attacks at all
export const NO_ATTACKS: Attacks = { doubleCosts: false, extraLoadKw: 0, generationCutKw: 0 };
// Is any attack switched on
export const isAttacked = (a: Attacks) => a.doubleCosts || a.extraLoadKw > 0 || a.generationCutKw > 0;

// A player's own security, as the server sends it in "security"
export type SecurityView = {
  // Server time (ms) when coverage runs out, 0 = never bought
  coveredUntil: number;
  // What's being done to this grid. The simulation always uses this; the Security tab only SHOWS it while covered
  attacks: Attacks;
};

// One grid in the admin console, as the server sends it in "admin_state"
export type AdminPlayer = {
  name: string;
  guest: boolean;
  score: number;
  frequency: number;
  tripped: boolean;
  coveredUntil: number;
  attacks: Attacks;
};

// The Assets shop prices before any "double costs" attack. Game.tsx charges these, AssetsTab shows them
export const ASSET_PRICES = {
  storage: 100, // +100 kWh of battery
  wind: 100, // one wind turbine
  hydro: 1000, // one hydro generator
};

// The five tabs of the Operations panel (OpsPanel.tsx), in display order.
// Here instead of in OpsPanel.tsx so the admin's mirror (mirror.ts) can check a tab name it receives
export const OPS_TAB_KEYS = ['overview', 'genload', 'security', 'market', 'assets'] as const;
export type OpsTabKey = (typeof OPS_TAB_KEYS)[number];

// What the player owns
export interface ResourceState {
  // battery capacity
  storageUnits: number; 
  // Number of wind turbines
  windUnits: number;
  // Number of hydro generators
  hydroUnits: number;
  // Number of connected customers
  customerUnits: number;
}

// The target frequency
export const FREQ_SETPOINT = 60;
// The trip limits, FrequencyGauge uses these for the ends of its arc
export const FREQ_MIN = 58;
export const FREQ_MAX = 62;

// The three status levels shown on the gauge, the status pill, and the player list's avatar rings
export type FreqStatus = 'stable' | 'drifting' | 'critical';

// Turns a frequency into one of the three statuses
export function frequencyStatus(hz: number): FreqStatus {
  // How far from 60 Hz, ignoring direction (Math.abs turns -0.8 into 0.8), so too high and too low are treated alike.
  const off = Math.abs(hz - FREQ_SETPOINT);
  // Within 0.5 Hz (59.5–60.5) green
  if (off < 0.5) return 'stable';
  // Within 1.5 Hz (58.5–61.5) orange
  if (off < 1.5) return 'drifting';
  // Further out (within 0.5 Hz of tripping) red
  return 'critical';
}

// The words shown on screen for each status
export const statusLabel: Record<FreqStatus, string> = {
  stable: 'Stable',
  drifting: 'Drifting',
  critical: 'Near trip limit',
};

// Turns a number of seconds into a clock format
export function formatClock(totalSeconds: number) {
  // Whole hours, 3600 seconds per hour
  const h = Math.floor(totalSeconds / 3600);
  // Whole minutes left over
  const m = Math.floor((totalSeconds % 3600) / 60);
  // Seconds left over
  const s = totalSeconds % 60;
  // Makes every number at least 2 digits by adding a leading zero
  const pad = (n: number) => n.toString().padStart(2, '0');
  // Join them with colons, Hours aren't padded with extra zeros atm
  return `${h}:${pad(m)}:${pad(s)}`;
}

// Turns a number into money text
export function formatMoney(n: number) {
  return '$' + Math.floor(n).toLocaleString('en-US');
}