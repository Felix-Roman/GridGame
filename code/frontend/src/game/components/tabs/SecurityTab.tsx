// =============================================================================
// SecurityTab.tsx
// The Security tab: buy security coverage, see whether your grid is under attack, and stop the attack
//
// An admin can attack any grid (see backend/src/security.ts):
//   costs doubled in the Assets shop, extra load added, or generation cut
// The attack works whether or not you have coverage. Coverage ($5,000 for 15 minutes, buying again adds
// another 15) is what lets you SEE the attack here and switch it off with one button.
//
// Like the other tabs, this only draws what it's given and reports clicks up to Game.tsx (onBuy, onStop),
// which asks the server. The server checks the money and the coverage again itself.
// =============================================================================

import { useState } from 'react';
import Icon from '../Icon';
import { EmptyState } from '../Tabs';
import { SECURITY_BLOCK_S, SECURITY_PRICE, formatMoney, isAttacked, type SecurityView } from '../../types';
import { formatCountdown, secondsUntil, useNow } from '../../useNow';
import '../../security.css';

// The inputs handed down from Game.tsx through OpsPanel.tsx
type Props = {
  // Your money
  score: number;
  // Your coverage and the attacks on your grid, from the server
  security: SecurityView;
  // Your clock minus the server's clock, so the countdown is right
  serverOffsetMs: number;
  // true while your grid is down (you can't buy until you restart)
  tripped: boolean;
  // Ask the server for 15 more minutes. Resolves to null on success or an error message
  onBuy: () => Promise<string | null>;
  // Ask the server to switch the attack off
  onStop: () => Promise<string | null>;
};

// kW with commas and at most one decimal
const kw = (n: number) => `${n.toLocaleString('en-US', { maximumFractionDigits: 1 })} kW`;

export default function SecurityTab({ score, security, serverOffsetMs, tripped, onBuy, onStop }: Props) {
  // Redraws every second so the time left counts down
  const now = useNow(1000);
  // true while waiting for the server, so a double-click can't buy twice
  const [busy, setBusy] = useState(false);
  // The red error line, or null
  const [error, setError] = useState<string | null>(null);

  // Seconds of coverage left, and whether that's more than 0
  const left = secondsUntil(security.coveredUntil, serverOffsetMs, now);
  const covered = left > 0;
  const a = security.attacks;
  // Can you pay for another block right now
  const canAfford = score >= SECURITY_PRICE;
  const minutes = SECURITY_BLOCK_S / 60;

  // Runs a server request with the busy flag and the error line
  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    const err = await action();
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <>
      {/* Title, plus a green pill while covered */}
      <div className="gg-tabpanel-head">
        <h2>Security</h2>
        {covered && <span className="gg-pill-live">Covered · {formatCountdown(left)} left</span>}
      </div>

      {/* Buying coverage */}
      <section className="gg-shell" aria-labelledby="sec-cover-title">
        <div className="gg-shell-head">
          <h3 id="sec-cover-title">Coverage</h3>
          <span className="gg-muted">You have {formatMoney(score)}</span>
        </div>
        <p className="gg-sec-text">
          {covered
            ? `Your grid is monitored for another ${formatCountdown(left)}.`
            : 'Your grid is not monitored.'}{' '}
          {formatMoney(SECURITY_PRICE)} buys {minutes} minutes of security. While it lasts you can see whether your grid is under
          attack and stop it. Buying again adds another {minutes} minutes.
        </p>
        <div className="gg-form-foot">
          <button type="button" className="gg-btn primary" disabled={busy || tripped || !canAfford} onClick={() => run(onBuy)}>
            {covered ? `Add ${minutes} min for ${formatMoney(SECURITY_PRICE)}` : `Buy ${minutes} min for ${formatMoney(SECURITY_PRICE)}`}
          </button>
          {/* Why the button is disabled */}
          {tripped ? (
            <span>Restart your grid first.</span>
          ) : (
            !canAfford && <span>Need {formatMoney(SECURITY_PRICE - score)} more</span>
          )}
        </div>
        {error && <p className="gg-form-error" role="alert">{error}</p>}
      </section>

      {/* What's happening to your grid, only shown while covered */}
      <section className="gg-shell" aria-labelledby="sec-status-title">
        <div className="gg-shell-head"><h3 id="sec-status-title">Grid status</h3></div>
        {!covered ? (
          <EmptyState icon={<Icon name="shield" />} title="Status unknown">
            Without security you can't tell whether someone has tampered with your grid. Buy coverage to check for attacks and stop them.
          </EmptyState>
        ) : isAttacked(a) ? (
          // role="alert" makes screen readers announce it as soon as it appears
          <div className="gg-sec-alert" role="alert">
            <p className="gg-sec-alert-title">
              <Icon name="alert" />
              <strong>Your grid is under attack</strong>
            </p>
            <ul className="gg-sec-list">
              {a.doubleCosts && <li><strong>Costs doubled:</strong> everything in the Assets shop costs twice as much.</li>}
              {a.extraLoadKw > 0 && <li><strong>Extra load:</strong> {kw(a.extraLoadKw)} is being added to your load.</li>}
              {a.generationCutKw > 0 && <li><strong>Generation cut:</strong> your hydro and wind put in {kw(a.generationCutKw)} less.</li>}
            </ul>
            <button type="button" className="gg-btn danger" disabled={busy} onClick={() => run(onStop)}>
              Stop the attack
            </button>
          </div>
        ) : (
          <p className="gg-sec-ok">
            <Icon name="check" />
            No attacks detected. Your grid is running normally.
          </p>
        )}
      </section>
    </>
  );
}
