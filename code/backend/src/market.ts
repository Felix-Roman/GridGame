// =============================================================================
// market.ts
// Power contracts between players in one game. The server is the referee.
// it keeps the list, makes sure an offer is only bought once, and tells the buyer and seller when money changes hands.
// Each player's own browser applies the power to their grid while the contract is active
//
// The seller picks three things: the power (kW), how long (20 s to 15 min) and the total price ($0 to $1,000,000).
// The buyer pays the whole price the moment they buy, and the seller gets it then.
//
// If either player's grid fails (trips) while a contract is running, the contract ends early:
// the power stops for both of them, and NO money moves back. The seller keeps the payment
// whether they were the one who failed or the buyer was.
//
// Energy uses the same /60 as the frontend battery (engine.ts, from the LabVIEW battery calc):
// energy (kWh) = power (kW) * duration (s) * TIME_SCALE / 3600 = power * duration / 60
// =============================================================================
import crypto from 'crypto';

// How many game seconds pass per real second, used in the energy formula
// MUST MATCH GAME_SECONDS_PER_SECOND in frontend/src/game/engine.ts (3600 / SIM.BATTERY_DIVISOR = 60)
export const TIME_SCALE = 60;
// Each player can have at most 5 unsold offers at once
const MAX_OPEN_PER_SELLER = 5;
// The list is trimmed to about 40 contracts by removing old finished ones, so it can't grow forever
const MAX_KEPT = 40;

// The limits on an offer. MUST MATCH the LIMITS in frontend/src/game/components/tabs/MarketTab.tsx
export const LIMITS = {
  // Power in kW. Decimals are fine; it is rounded to 0.1 kW
  powerMinKw: 1,
  powerMaxKw: 10_000,
  // Duration in real seconds: 20 s to 15 minutes. Rounded to whole seconds
  durationMinS: 20,
  durationMaxS: 15 * 60,
  // The total price for the whole contract in dollars. Rounded to cents
  priceMin: 0,
  priceMax: 1_000_000,
};

// The five possible states
//   open      waiting for a buyer
//   active    bought and running
//   done      ran for its full time
//   ended     stopped early because the buyer's or seller's grid failed (no refund)
//   cancelled withdrawn before anyone bought it
export type ContractStatus = 'open' | 'active' | 'done' | 'ended' | 'cancelled';

// One contract
export interface Contract {
  // A short random id the Buy and Cancel buttons send it back
  id: string;
  // Who is selling, names are unique inside a game, so a name identifies a player
  seller: string;
  // Who bought it, or null while it's still open
  buyer: string | null;
  // How much power in kW
  powerKw: number;
  // How long it runs in real seconds
  durationS: number;
  // The full price the seller asked for, paid all at once when someone buys it
  totalPrice: number;
  // totalPrice divided by the energy, only so the Market tab can show $/kWh
  pricePerKwh: number;
  // what state it is currently in
  status: ContractStatus;
  // When it was created
  createdAt: number;
  // When an active contract ends (or ended, for "ended" ones)
  endsAt: number | null;
  // Why it ended early or was cancelled by the server, like "Michael's grid failed". null otherwise
  endedReason: string | null;
}

// One game's market contracts and a "changed" flag
export interface Market {
  // Every contract in this game oldest first
  contracts: Contract[];
  // true when something changed so gameSocket.ts can broadcastsand reset it
  dirty: boolean;
}

// Makes an empty market that games.ts calls when a game is created
// "(): Market =>" is a function with no inputs that returns a Market
// The object is wrapped in ( ) so JavaScript reads { ... } as an object, not a block of code
export const newMarket = (): Market => ({ contracts: [], dirty: false });

// What makeOffer and acceptOffer return
export type MarketResult = { ok: true; contract: Contract } | { ok: false; error: string };

// Rounds to 2 decimal places for money
const round2 = (n: number) => Math.round(n * 100) / 100;
// Rounds to 1 decimal place for power
const round1 = (n: number) => Math.round(n * 10) / 10;

// Is v a real number between min and max rejects text, NaN and Infinity
const isNum = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

// "1,000,000" style numbers for the error messages
const fmt = (n: number) => n.toLocaleString('en-US');

// Keeps the list from growing forever check the MAX_KEPT contracts
// the OLDEST finished, ended or cancelled ones are removed, Open and active ones are never removed
function prune(m: Market) {
  // All finished, ended or cancelled contracts oldest first
  const finished = m.contracts.filter((c) => c.status === 'done' || c.status === 'ended' || c.status === 'cancelled');
  // Under the limit or nothing that can be removed then do nothing
  if (m.contracts.length <= MAX_KEPT || finished.length === 0) return;
  // figure out how many are over the limit take that many of the oldest finished ones off
  const drop = new Set(finished.slice(0, m.contracts.length - MAX_KEPT).map((c) => c.id));
  // Rebuild the list without those ids
  m.contracts = m.contracts.filter((c) => !drop.has(c.id));
}

// A player offers power for sale. body = { powerKw, durationS, totalPrice } from the Market tab
export function makeOffer(m: Market, seller: string, body: unknown): MarketResult {
  // Make sure body is an object or use an empty one so reading its fields can't crash
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  // Check each number is real and within its range. The same limits are checked in MarketTab.tsx,
  // but the browser's checks can be skipped by a cheater or hacker, so the server checks again
  if (!isNum(b.powerKw, LIMITS.powerMinKw, LIMITS.powerMaxKw)) {
    return { ok: false, error: `Power must be ${fmt(LIMITS.powerMinKw)}–${fmt(LIMITS.powerMaxKw)} kW.` };
  }
  if (!isNum(b.durationS, LIMITS.durationMinS, LIMITS.durationMaxS)) {
    return { ok: false, error: `Duration must be ${LIMITS.durationMinS} s to ${LIMITS.durationMaxS / 60} min.` };
  }
  if (!isNum(b.totalPrice, LIMITS.priceMin, LIMITS.priceMax)) {
    return { ok: false, error: `Price must be $${fmt(LIMITS.priceMin)}–$${fmt(LIMITS.priceMax)}.` };
  }
  // Count this seller's offers that are still open
  const open = m.contracts.filter((c) => c.seller === seller && c.status === 'open').length;
  // Already 5 or whatever max it is? Refuse em the dirty spammer
  if (open >= MAX_OPEN_PER_SELLER) return { ok: false, error: `You can have at most ${MAX_OPEN_PER_SELLER} open offers.` };

  // Tidy the numbers up to look pretty
  const powerKw = round1(b.powerKw);
  const durationS = Math.round(b.durationS);
  const totalPrice = round2(b.totalPrice);
  // The energy this contract delivers, in kWh (always more than 0 with the limits above)
  const energyKwh = (powerKw * durationS * TIME_SCALE) / 3600;
  // Build the new contract
  const contract: Contract = {
    // 4 random bytes written as 8 hexadecimal characters
    id: crypto.randomBytes(4).toString('hex'),
    // seller: seller
    seller,
    // Nobody has bought it yet
    buyer: null,
    // The tidied numbers
    powerKw,
    durationS,
    // The full price, fixed now so it can't change after someone sees it
    totalPrice,
    pricePerKwh: round2(totalPrice / energyKwh),
    // Waiting for a buyer
    status: 'open',
    // timestamp
    createdAt: Date.now(),
    // Not running yet
    endsAt: null,
    endedReason: null,
  };

  // Add it to the end of the list
  m.contracts.push(contract);
  // Something changed broadcast on the next tick
  m.dirty = true;
  // Trim old finished contracts if the list is too long
  prune(m);
  return { ok: true, contract };
}

// A player buys an open offer. buyerScore is the buyer's last reported money.
export function acceptOffer(m: Market, buyer: string, id: unknown, buyerScore: number, sellerPresent: boolean): MarketResult {
  // Find the contract with that id
  const c = m.contracts.find((x) => x.id === id);
  // Doesn't exist, or isn't open any more someone else bought it first, or it was cancelled
  // This one check is what guarantees an offer can only be sold once
  if (!c || c.status !== 'open') return { ok: false, error: 'That offer is no longer available.' };
  // No buying from yourself
  if (c.seller === buyer) return { ok: false, error: "You can't buy your own offer." };
  // The seller left and this offer somehow wasn't withdrawn yet cancel it now so nobody else tries
  if (!sellerPresent) {
    // Move it to cancelled
    c.status = 'cancelled';
    c.endedReason = 'The seller left the game';
    // broadcast the change
    m.dirty = true;
    // tell the buyer why.
    return { ok: false, error: 'The seller has left the game.' };
  }

  // Not enough money for the full price
  if (buyerScore < c.totalPrice) return { ok: false, error: 'You don’t have enough money for this contract.' };
  // All good it's now running
  c.status = 'active';
  // Record who bought it
  c.buyer = buyer;
  // It ends durations seconds from now
  c.endsAt = Date.now() + c.durationS * 1000;
  // Broadcast the change
  m.dirty = true;
  // gameSocket.ts then tells the buyer to pay and the seller to get paid
  return { ok: true, contract: c };
}

// The seller withdraws an open offer. Returns true if it was cancelled
export function cancelOffer(m: Market, seller: string, id: unknown): boolean {
  // Find the contract
  const c = m.contracts.find((x) => x.id === id);
  // Only cancel it if it exists and is still open and belongs to THIS player you can't cancel someone else's
  if (!c || c.status !== 'open' || c.seller !== seller) return false;
  // Withdraw it
  c.status = 'cancelled';
  // Broadcast the change
  m.dirty = true;
  return true;
}

// When a player leaves, their unsold offers are withdrawn
// gameSocket.ts calls this from leave()
export function cancelOffersBy(m: Market, seller: string) {
  // Look at every contract
  for (const c of m.contracts) {
    // This seller and still open
    if (c.seller === seller && c.status === 'open') {
      // Withdraw it
      c.status = 'cancelled';
      c.endedReason = 'The seller left the game';
      // Broadcast the change
      m.dirty = true;
    }
  }
}

// A player's grid failed. gameSocket.ts calls this the moment their "tripped" flag turns on.
// Every RUNNING contract they are in (as buyer or seller) ends now, and the power stops for both
// players on the next broadcast. No money moves: the seller was paid when it was bought and keeps it.
// Their OPEN offers are withdrawn too, since a failed grid can't supply anyone.
// Returns how many contracts it changed
export function endContractsFor(m: Market, player: string, now = Date.now()): number {
  let changed = 0;
  for (const c of m.contracts) {
    if (c.status === 'active' && (c.seller === player || c.buyer === player)) {
      c.status = 'ended';
      // Record when it really stopped, so the Market tab doesn't show time left
      c.endsAt = now;
      c.endedReason = `${player}'s grid failed`;
      changed++;
    } else if (c.status === 'open' && c.seller === player) {
      c.status = 'cancelled';
      c.endedReason = `${player}'s grid failed`;
      changed++;
    }
  }
  if (changed > 0) m.dirty = true;
  return changed;
}

// Marks running contracts whose time is up as done, Call regularly
// gameSocket.ts calls it 4 times a second
export function expireContracts(m: Market, now = Date.now()) {
  // Look at every contract
  for (const c of m.contracts) {
    // if that time has passed
    if (c.status === 'active' && c.endsAt !== null && c.endsAt <= now) {
      // It's finished Both browsers see "done" in the next broadcast and stop applying the power
      c.status = 'done';
      // Broadcast the change
      m.dirty = true;
    }
  }
}

// What clients receive
export const publicContracts = (m: Market) => m.contracts.map(({ createdAt: _c, ...rest }) => rest);
