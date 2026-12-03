// =============================================================================
// AdminConsole.tsx
// What an admin sees instead of a grid: every player's grid in the game, with its security coverage,
// and the controls to attack it. Game.tsx shows this when the server lets you in as an admin.
//
// The three attacks (rules in backend/src/security.ts):
//   Double costs     on/off: everything in the player's Assets shop costs twice as much
//   Extra load       a number of kW added to the player's load
//   Generation cut   a number of kW taken off what the player's hydro and wind put in
// Each one starts straight away and stays until the player stops it from their Security tab (which
// needs coverage), you remove it here, or their grid trips and they restart.
//
// Admins are invisible to players: they aren't in the player list or the lobby's player count.
// =============================================================================

import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import Icon from './Icon';
import { EmptyState } from './Tabs';
import { formatMoney, frequencyStatus, isAttacked, type AdminPlayer, type AttackKind } from '../types';
import { formatCountdown, secondsUntil, useNow } from '../useNow';
import '../security.css';

// The biggest kW value the server accepts. MUST MATCH ATTACK_MAX_KW in backend/src/security.ts
const ATTACK_MAX_KW = 100_000;

type Props = {
  roomId: string;
  gameName: string;
  // The admin's own account name
  adminName: string;
  connected: boolean;
  // Every grid in the game, from the server's "admin_state"
  players: AdminPlayer[];
  // Your clock minus the server's clock, for the coverage countdowns
  serverOffsetMs: number;
  // Set one attack on one grid. Resolves to null on success or an error message
  onAttack: (target: string, kind: AttackKind, value: boolean | number) => Promise<string | null>;
  // Remove every attack from one grid
  onClear: (target: string) => Promise<string | null>;
};

// kW with commas and at most one decimal
const kw = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })} kW`;

// Reads a typed kW value. Commas and spaces are fine, an empty box is NaN (not a number)
function readKw(text: string) {
  const cleaned = text.replace(/[\s,]/g, '');
  return cleaned === '' ? NaN : Number(cleaned);
}

export default function AdminConsole({ roomId, gameName, adminName, connected, players, serverOffsetMs, onAttack, onClear }: Props) {
  // Redraws every second so the coverage countdowns move
  const now = useNow(1000);
  // How many grids are under attack right now, for the heading
  const attackedCount = players.filter((p) => isAttacked(p.attacks)).length;

  return (
    // gg-app gives this screen the same colors and fonts as the game
    <div className="gg-app gg-admin">
      <header className="gg-topbar">
        <div className="gg-brand">
          <Icon name="grid" />
          <h1>GridGame</h1>
          <span className="gg-room">Room <strong>{roomId}</strong></span>
          <span className="gg-admin-badge"><Icon name="shield" /> Admin</span>
        </div>
        {/* Connection indicator, the same as the game's top bar */}
        <span className={`gg-conn${connected ? ' online' : ''}`} role="status">
          <i aria-hidden="true" />
          {connected ? 'Online' : 'Offline'}
        </span>
        {/* Leaving the page closes the connection, which takes you out of the game */}
        <Link to="/" className="gg-btn">Leave</Link>
      </header>

      <main className="gg-admin-body">
        <div className="gg-tabpanel-head">
          <h2>Security console{gameName ? ` · ${gameName}` : ''}</h2>
          <span className="gg-muted">
            Watching as {adminName} · {players.length} {players.length === 1 ? 'grid' : 'grids'}, {attackedCount} under attack
          </span>
        </div>
        <p className="gg-muted gg-admin-intro">
          Attacks start straight away. They stay until the player stops them from their Security tab, you remove them here,
          or their grid trips and they restart. Players without security coverage can't see them.
        </p>

        {players.length === 0 ? (
          <EmptyState icon={<Icon name="users" />} title="No players yet">
            Grids appear here as soon as players join this game.
          </EmptyState>
        ) : (
          <div className="gg-admin-grid">
            {players.map((p) => (
              // key = the name, which is unique in a game
              <GridCard key={p.name} player={p} offsetMs={serverOffsetMs} now={now} onAttack={onAttack} onClear={onClear} />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

// One player's grid: what it's doing, its coverage, and the attack controls
function GridCard({
  player: p,
  offsetMs,
  now,
  onAttack,
  onClear,
}: {
  player: AdminPlayer;
  offsetMs: number;
  now: number;
  onAttack: Props['onAttack'];
  onClear: Props['onClear'];
}) {
  // A unique prefix for this card's element ids (names can contain spaces, so they can't be ids)
  const id = useId();
  // The two kW boxes, kept as text exactly as typed
  const [loadText, setLoadText] = useState('');
  const [cutText, setCutText] = useState('');
  // true while waiting for the server
  const [busy, setBusy] = useState(false);
  // The red error line, or null
  const [error, setError] = useState<string | null>(null);

  const a = p.attacks;
  const attacked = isAttacked(a);
  const status = frequencyStatus(p.frequency);
  // Coverage left in seconds (0 = none)
  const covered = secondsUntil(p.coveredUntil, offsetMs, now);

  // Runs a server request with the busy flag and the error line. Returns true if it worked
  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    const err = await action();
    setBusy(false);
    if (err) setError(err);
    return !err;
  };

  // "Set" on one of the kW boxes. 0 switches that attack off
  const submitKw = async (e: FormEvent, kind: 'extraLoad' | 'generationCut', text: string, clear: () => void) => {
    e.preventDefault();
    const value = readKw(text);
    if (!(value >= 0 && value <= ATTACK_MAX_KW)) {
      return setError(`Enter 0 to ${ATTACK_MAX_KW.toLocaleString('en-US')} kW (0 turns it off).`);
    }
    if (await run(() => onAttack(p.name, kind, value))) clear();
  };

  return (
    <section className={`gg-shell gg-admin-card${attacked ? ' attacked' : ''}`} aria-labelledby={`${id}-name`}>
      <div className="gg-shell-head">
        <h3 id={`${id}-name`}>
          {p.name}
          {p.guest && <span className="gg-muted"> (guest)</span>}
        </h3>
        {p.tripped ? (
          <span className="gg-tripped">Grid down</span>
        ) : attacked ? (
          <span className="gg-sec-tag">Under attack</span>
        ) : (
          <span className="gg-muted">No attacks</span>
        )}
      </div>

      {/* What the grid is doing */}
      <dl className="gg-admin-stats">
        <div className={`is-${status}`}>
          <dt>Frequency</dt>
          <dd className="gg-admin-freq">{p.frequency.toFixed(2)} Hz</dd>
        </div>
        <div>
          <dt>Money</dt>
          <dd>{formatMoney(p.score)}</dd>
        </div>
        <div>
          <dt>Security</dt>
          <dd>{covered > 0 ? `${formatCountdown(covered)} left` : 'None'}</dd>
        </div>
      </dl>

      {/* Double costs: one on/off button */}
      <div className="gg-admin-row">
        <div>
          <strong>Double costs</strong>
          <span className="gg-muted">{a.doubleCosts ? 'On: shop prices ×2' : 'Off'}</span>
        </div>
        <button
          type="button"
          className={`gg-btn${a.doubleCosts ? '' : ' danger'}`}
          // Switching on needs a running grid, switching off is always allowed
          disabled={busy || (p.tripped && !a.doubleCosts)}
          onClick={() => run(() => onAttack(p.name, 'doubleCosts', !a.doubleCosts))}
        >
          {a.doubleCosts ? 'Turn off' : 'Turn on'}
        </button>
      </div>

      {/* Extra load: type kW, Set. "Off" sends 0 */}
      <form className="gg-admin-row" noValidate onSubmit={(e) => submitKw(e, 'extraLoad', loadText, () => setLoadText(''))}>
        <div>
          <label htmlFor={`${id}-load`}><strong>Extra load</strong></label>
          <span className="gg-muted">{a.extraLoadKw > 0 ? `On: +${kw(a.extraLoadKw)}` : 'Off'}</span>
        </div>
        <div className="gg-admin-set">
          <input id={`${id}-load`} className="gg-input" type="text" inputMode="decimal" autoComplete="off" placeholder="kW"
            value={loadText} onChange={(e) => { setLoadText(e.target.value); setError(null); }} />
          <button type="submit" className="gg-btn danger" disabled={busy || p.tripped}>Set</button>
          {a.extraLoadKw > 0 && (
            <button type="button" className="gg-btn" disabled={busy} onClick={() => run(() => onAttack(p.name, 'extraLoad', 0))}>Off</button>
          )}
        </div>
      </form>

      {/* Generation cut: type kW, Set. "Off" sends 0 */}
      <form className="gg-admin-row" noValidate onSubmit={(e) => submitKw(e, 'generationCut', cutText, () => setCutText(''))}>
        <div>
          <label htmlFor={`${id}-cut`}><strong>Generation cut</strong></label>
          <span className="gg-muted">{a.generationCutKw > 0 ? `On: −${kw(a.generationCutKw)}` : 'Off'}</span>
        </div>
        <div className="gg-admin-set">
          <input id={`${id}-cut`} className="gg-input" type="text" inputMode="decimal" autoComplete="off" placeholder="kW"
            value={cutText} onChange={(e) => { setCutText(e.target.value); setError(null); }} />
          <button type="submit" className="gg-btn danger" disabled={busy || p.tripped}>Set</button>
          {a.generationCutKw > 0 && (
            <button type="button" className="gg-btn" disabled={busy} onClick={() => run(() => onAttack(p.name, 'generationCut', 0))}>Off</button>
          )}
        </div>
      </form>

      {error && <p className="gg-form-error" role="alert">{error}</p>}
      <div className="gg-form-foot">
        <button type="button" className="gg-btn" disabled={busy || !attacked} onClick={() => run(() => onClear(p.name))}>
          Remove all attacks
        </button>
      </div>
    </section>
  );
}
