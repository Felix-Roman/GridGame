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
//
// "View grid" on a card swaps the console for a live, read-only mirror of that player's screen, drawn
// by the same GridScreen.tsx the player sees, from the frames their browser streams (mirror.ts).
// Everything in the mirror is switched off ("inert"); the bar above it has Back to console and
// the attack controls for that player, so you can attack and watch the effect at the same time.
// =============================================================================

import { Component, useId, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import Icon from './Icon';
import { EmptyState } from './Tabs';
import GridScreen from './GridScreen';
import {
  NO_ATTACKS,
  formatMoney,
  frequencyStatus,
  isAttacked,
  type AdminPlayer,
  type AttackKind,
  type Contract,
  type PlayerData,
} from '../types';
import type { MirrorScreen } from '../mirror';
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
  // ---- View grid ----
  // The player list exactly as players see it, and the game's contracts, for drawing the mirror
  roster: PlayerData[];
  contracts: Contract[];
  // Whose screen is being viewed (null = the console), the latest mirror of it, and any error
  viewing: string | null;
  mirror: MirrorScreen | null;
  viewError: string | null;
  // Start viewing a player, or null to go back to the console
  onView: (name: string | null) => void;
};

// kW with commas and at most one decimal
const kw = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })} kW`;

// Reads a typed kW value. Commas and spaces are fine, an empty box is NaN (not a number)
function readKw(text: string) {
  const cleaned = text.replace(/[\s,]/g, '');
  return cleaned === '' ? NaN : Number(cleaned);
}

export default function AdminConsole(props: Props) {
  const { roomId, gameName, adminName, connected, players, serverOffsetMs, onAttack, onClear, viewing, onView } = props;
  // Redraws every second so the coverage countdowns move
  const now = useNow(1000);
  // How many grids are under attack right now, for the heading
  const attackedCount = players.filter((p) => isAttacked(p.attacks)).length;

  // Viewing someone's screen: the mirror replaces the console
  if (viewing !== null) return <MirrorView {...props} viewing={viewing} />;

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
              <GridCard key={p.name} player={p} offsetMs={serverOffsetMs} now={now} onAttack={onAttack} onClear={onClear} onView={() => onView(p.name)} />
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
  onView,
}: {
  player: AdminPlayer;
  offsetMs: number;
  now: number;
  onAttack: Props['onAttack'];
  onClear: Props['onClear'];
  // Shows the "View grid" button when given. Left out in the mirror's own attack panel
  onView?: () => void;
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
        {onView && (
          <button type="button" className="gg-btn primary" onClick={onView}>
            <Icon name="grid" /> View grid
          </button>
        )}
        <button type="button" className="gg-btn" disabled={busy || !attacked} onClick={() => run(() => onClear(p.name))}>
          Remove all attacks
        </button>
      </div>
    </section>
  );
}

// Does nothing. The mirror is read-only, so every button in it gets one of these
const noop = () => {};
const noopAsync = async () => null;

// How long without a frame before the mirror stops saying "Live". A player's browser slows its
// timers to about once a second when their tab is in the background, which still counts as live
const STALE_MS = 2500;

// The live mirror of one player's screen, with a bar on top
function MirrorView({
  roomId,
  connected,
  players,
  serverOffsetMs,
  onAttack,
  onClear,
  roster,
  contracts,
  viewing,
  mirror,
  viewError,
  onView,
}: Props & { viewing: string }) {
  // Redraws twice a second so "No update for 5 s" counts up
  const now = useNow(500);
  // The attack controls panel, open or closed
  const [attacksOpen, setAttacksOpen] = useState(false);
  // This player's security and attacks, from admin_state. Missing = they left the game
  const target = players.find((p) => p.name === viewing);
  // Seconds since the last frame, or null before the first one
  const ageS = mirror ? Math.max(0, Math.floor((now - mirror.receivedAt) / 1000)) : null;
  const live = mirror !== null && now - mirror.receivedAt < STALE_MS;

  // The short status next to the name
  const status = viewError
    ? viewError
    : !target
      ? `${viewing} has left the game`
      : !mirror
        ? 'Connecting…'
        : live
          ? 'Live'
          : `No update for ${ageS} s (their tab may be in the background, or their connection dropped)`;

  return (
    // gg-app for the colors and fonts. gg-mirror-mode lays it out as the bar and the stage
    <div className="gg-app gg-admin gg-mirror-mode">
      <div className="gg-mirror-bar">
        <button type="button" className="gg-btn" onClick={() => onView(null)}>
          ← Back to console
        </button>
        <div className="gg-mirror-title">
          <strong>{viewing}'s screen</strong>
          {/* role="status" reads changes out loud, like "has left the game" */}
          <span className={`gg-mirror-status${live ? ' live' : ''}`} role="status">
            {live && <i aria-hidden="true" />}
            {status}
          </span>
        </div>
        <span className="gg-muted gg-mirror-note">Read-only. You see exactly what they see.</span>
        {/* YOUR connection. The "Online" in the mirrored top bar below is theirs */}
        <span className={`gg-conn${connected ? ' online' : ''}`}>
          <i aria-hidden="true" />
          {connected ? "You're online" : "You're offline"}
        </span>
        {target && (
          <button
            type="button"
            className={`gg-btn${isAttacked(target.attacks) ? ' danger' : ''}`}
            aria-expanded={attacksOpen}
            aria-controls="mirror-attacks"
            onClick={() => setAttacksOpen((o) => !o)}
          >
            <Icon name="shield" /> Attack controls{isAttacked(target.attacks) ? ' · on' : ''}
          </button>
        )}
      </div>

      <div className="gg-mirror-stage">
        {/* inert: nothing in the mirror can be clicked, focused or typed in */}
        <div className="gg-mirror-screen" inert>
          {mirror ? (
            // If a frame ever makes the screen crash, show a message instead of losing the console
            <MirrorBoundary key={viewing}>
              <GridScreen
                roomId={roomId}
                // "Online" in their top bar while their frames keep arriving
                connected={live}
                players={roster}
                myName={mirror.name}
                rosterOpen={mirror.rosterOpen}
                onToggleRoster={noop}
                opsTab={mirror.opsTab}
                onOpsTabChange={noop}
                score={mirror.score}
                timeSeconds={mirror.timeSeconds}
                resources={mirror.resources}
                sim={mirror.sim}
                history={mirror.history}
                autoOn={mirror.autoOn}
                gains={mirror.gains}
                manualDial={mirror.manualDial}
                onDialChange={noop}
                onGainsChange={noop}
                onToggleAuto={noop}
                onBuyStorage={noop}
                onBuyWind={noop}
                onBuyHydro={noop}
                onAddCustomer={noop}
                contracts={contracts}
                serverOffsetMs={serverOffsetMs}
                onOffer={noopAsync}
                onAccept={noopAsync}
                onCancel={noop}
                // Their Security tab shows what the server knows, the same thing their own browser was sent
                security={{ coveredUntil: target?.coveredUntil ?? 0, attacks: target?.attacks ?? NO_ATTACKS }}
                onBuySecurity={noopAsync}
                onStopAttack={noopAsync}
                costFactor={target?.attacks.doubleCosts ? 2 : 1}
                onRestart={noop}
              />
            </MirrorBoundary>
          ) : (
            <EmptyState icon={<Icon name="grid" />} title={target ? `Waiting for ${viewing}'s screen…` : `${viewing} isn't in the game`}>
              {target
                ? 'Their game starts sending its screen as soon as it hears you are watching. This takes a moment.'
                : 'Go back to the console to pick another grid.'}
            </EmptyState>
          )}
        </div>

        {/* The same attack card as the console, floating over the mirror */}
        {attacksOpen && target && (
          <div className="gg-mirror-drawer" id="mirror-attacks">
            <GridCard player={target} offsetMs={serverOffsetMs} now={now} onAttack={onAttack} onClear={onClear} />
          </div>
        )}
      </div>
    </div>
  );
}

// Catches a crash while drawing the mirror, so one bad frame can't take down the whole console.
// React only offers this as a class component. key={viewing} above starts a fresh one per player
class MirrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed) {
      return (
        <EmptyState icon={<Icon name="alert" />} title="Couldn't draw this screen">
          Something in this player's game data couldn't be shown. Go back to the console and view them again.
        </EmptyState>
      );
    }
    return this.props.children;
  }
}
