// =============================================================================
// GridScreen.tsx
// Everything a player sees while playing: the top bar, the players rail, the control deck,
// the Operations tabs, and the Game Over card when the grid trips.
//
// It only DRAWS what it's given and reports clicks through the "on..." functions, so it is used twice:
//   Game.tsx          the player's own game, with real values and real click handlers
//   AdminConsole.tsx  an admin's live mirror of one player's screen, drawn from the values that
//                     player's browser streams (mirror.ts), with clicks switched off
// Because both use this one component, the mirror always looks exactly like the player's screen.
// =============================================================================

import type { Contract, OfferInput, OpsTabKey, PidGains, PlayerData, ResourceState, SecurityView } from '../types';
import { SIM } from '../engine';
import type { HistoryPoint, SimSnapshot } from '../useGridSim';
// The "Grid tripped" screen.
import GameOver from './GameOver';
// The bar across the top of the screen.
import TopBar from './TopBar';
// The collapsible list of players on the left.
import PlayerRoster from './PlayerRoster';
// The always-visible center panel: frequency gauge, battery, power dial, automatic control.
import ControlDeck from './ControlDeck';
// The right-hand panel with the Overview / Generation & load / Security / Market / Assets tabs.
import OpsPanel from './OpsPanel';

export type GridScreenProps = {
  // The game code shown in the "Room" chip
  roomId: string;
  // Online/Offline indicator
  connected: boolean;
  // Everyone in the room, and whose screen this is (marked "You" in the list)
  players: PlayerData[];
  myName: string;
  // Players list open or collapsed, and the toggle
  rosterOpen: boolean;
  onToggleRoster: () => void;
  // Which Operations tab is open, and the function that changes it
  opsTab: OpsTabKey;
  onOpsTabChange: (tab: OpsTabKey) => void;
  // Money, game clock and what they own
  score: number;
  timeSeconds: number;
  resources: ResourceState;
  // The simulation's latest values and the chart history
  sim: SimSnapshot;
  history: HistoryPoint[];
  // Automatic control, the gains and the manual dial
  autoOn: boolean;
  gains: PidGains;
  manualDial: number;
  onDialChange: (kw: number) => void;
  onGainsChange: (g: PidGains) => void;
  onToggleAuto: () => void;
  // Assets shop buttons
  onBuyStorage: () => void;
  onBuyWind: () => void;
  onBuyHydro: () => void;
  onAddCustomer: () => void;
  // Market tab
  contracts: Contract[];
  serverOffsetMs: number;
  onOffer: (o: OfferInput) => Promise<string | null>;
  onAccept: (id: string) => Promise<string | null>;
  onCancel: (id: string) => void;
  // Security tab
  security: SecurityView;
  onBuySecurity: () => Promise<string | null>;
  onStopAttack: () => Promise<string | null>;
  // 1 normally, 2 during a "double costs" attack. The shop shows prices times this
  costFactor: number;
  // The Restart button on the Game Over card
  onRestart: () => void;
};

export default function GridScreen(p: GridScreenProps) {
  // The grid is down when the simulation says it tripped low or high
  const tripped = p.sim.tripped !== null;
  // Money earned per second, shown under the score in the top bar and in the Overview tab
  const incomePerSecond = tripped ? 0 : SIM.INCOME_PER_CUSTOMER * p.resources.customerUnits;

  return (
    <div className="gg-app">
      {/* The top bar. Each prop hands it a value to show, or a function to call when clicked. */}
      <TopBar
        // Game code shown in the "Room" chip
        roomId={p.roomId}
        // Current score
        score={p.score}
        // Shown as "+$300/s" under the score
        incomePerSecond={incomePerSecond}
        // Shown as the h:mm:ss clock
        timeSeconds={p.timeSeconds}
        // Online/Offline indicator
        connected={p.connected}
        // Number on the "Players" button
        playerCount={p.players.length}
        // Whether the Players button shows as pressed
        rosterOpen={p.rosterOpen}
        // Clicking Players flips the roster between open and collapsed
        onToggleRoster={p.onToggleRoster}
      // Closes the TopBar element
      />
      <div className="gg-body">
        <PlayerRoster
          // Everyone in the room
          players={p.players}
          // Used to mark "You" and list you first
          currentUsername={p.myName}
          // Collapsed is the opposite of open
          collapsed={!p.rosterOpen}
          // The arrow button inside the roster also toggles it
          onToggle={p.onToggleRoster}
          // Used to size each player's battery bar
          batteryCapacity={p.resources.storageUnits}
        // Closes the PlayerRoster element
        />
        <ControlDeck
          frequency={p.sim.frequency}
          rocof={p.sim.rocof}
          battery={p.sim.battery}
          batteryCapacity={p.resources.storageUnits}
          batteryFlowKw={p.sim.batteryKw}
          spilledKw={p.sim.burnKw}
          dial={p.autoOn ? p.sim.command : p.manualDial}
          autoOn={p.autoOn}
          gains={p.gains}
          onDialChange={p.onDialChange}
          onGainsChange={p.onGainsChange}
          onToggleAuto={p.onToggleAuto}
        />
        <OpsPanel
          // Which tab is open
          active={p.opsTab}
          onActiveChange={p.onOpsTabChange}
          // Available funds shown in the shop
          score={p.score}
          // Owned counts shown in the shop and Overview
          resources={p.resources}
          // Income shown in the Overview tab
          incomePerSecond={incomePerSecond}
          // Called by the "Buy for $100" storage button
          onBuyStorage={p.onBuyStorage}
          // Called by the wind turbine button
          onBuyWind={p.onBuyWind}
          // Called by the hydro generator button
          onBuyHydro={p.onBuyHydro}
          // Called by the "Add customer" button
          onAddCustomer={p.onAddCustomer}
          // Live values for the Overview tab and chart history for Generation & load
          sim={p.sim}
          history={p.history}
          // Market tab
          contracts={p.contracts}
          myName={p.myName}
          serverOffsetMs={p.serverOffsetMs}
          onOffer={p.onOffer}
          onAccept={p.onAccept}
          onCancel={p.onCancel}
          // Security tab
          security={p.security}
          tripped={tripped}
          onBuySecurity={p.onBuySecurity}
          onStopAttack={p.onStopAttack}
          // Shop prices times this (2 during a "double costs" attack)
          costFactor={p.costFactor}
        />
      </div>
      {/* When the frequency leaves 58–62 Hz: the game-over screen with a Restart button. */}
      {p.sim.tripped && (
        <GameOver
          reason={p.sim.tripped}
          timeSeconds={p.timeSeconds}
          score={p.score}
          deliveredKwh={p.sim.deliveredKwh}
          wastedKwh={p.sim.wastedKwh}
          onRestart={p.onRestart}
        />
      )}
    </div>
  );
}
