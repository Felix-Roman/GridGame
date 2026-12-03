// =============================================================================
// Game.tsx
// The main game screen. It owns the game's state (score, time, owned assets,
// the player list) and the Socket.IO connection, and it lays out the four
// visual pieces of the screen:
//
//   TopBar        (score, time, room code, players toggle)
//   [Players rail] [Control deck: always visible] [Operations tabs]
//
// Every child component only draws what it is given and reports clicks back
// up through callback props, so all of the game logic lives in this file.
//
// Simulation: engine.ts models the physics (swing equation + battery, 100x a second)
// and the PID control law (10x a second), driven by Idaho Falls Power data;
// useGridSim runs it and redraws 10 times a second. Money, assets, the market and the
// game-over screen are handled here.
//
// Joining: the URL is /game/<gameId>. The page connects, asks the server to
// join (sending your name + the remembered password), and shows JoinScreen
// until the server says yes. Guests and logged-in players both work.
//
// Admins: if the server lets you in as an admin (an account with role "admin"), you watch instead of
// playing. There is no grid; the page shows the security console (AdminConsole.tsx) with every grid
// and the attack controls. Players get attacked through the "security" event and fight back from the
// Security tab (SecurityTab.tsx).
//
// The screen itself is drawn by GridScreen.tsx. An admin can "View grid" to see a live mirror of one
// player's screen: the server sends that player "mirror_start", this file then sends a frame of the
// screen 10 times a second until "mirror_stop", and the admin's copy of this file draws the frames
// with the same GridScreen (see mirror.ts).
// =============================================================================

// React hooks: useEffect runs side effects (timers, sockets), useState stores values that redraw the screen when they change, useRef holds a value without redrawing.
import { useEffect, useRef, useState } from 'react';
// Router helpers: useParams reads :roomId from the URL, Navigate redirects.
import { useParams, Navigate } from 'react-router-dom';
// Socket is the TypeScript type for a connection object.
import type { Socket } from 'socket.io-client';
// "import type" pulls in only TypeScript types (no runtime code) that describe the shape of our data.
import type { AdminPlayer, AttackKind, Contract, OfferInput, OpsTabKey, PidGains, PlayerData, ResourceState, SecurityView } from './types';
// Shop prices and the "no attacks" value
import { ASSET_PRICES, NO_ATTACKS } from './types';
// The simulation and its tuning numbers.
import { SIM } from './engine';
import { useGridSim } from './useGridSim';
// The whole playing screen: top bar, players rail, control deck, Operations tabs and Game Over card.
import GridScreen from './components/GridScreen';
// Sending (players) and rebuilding (admins) live mirrors of a player's screen
import { MIRROR_FRAME_MS, applyFrame, buildFrame, type MirrorScreen, type MirrorState } from './mirror';
// The admins' screen: every grid in the game and the attack controls.
import AdminConsole from './components/AdminConsole';
// The "Joining… / enter password / can't join" screen shown before you're in.
import JoinScreen, { type JoinPhase } from './JoinScreen';
// Who is logged in (null = guest).
import { useAuth } from '../AuthContext';
// Opens the Socket.IO connection to the same server that served this page.
import { connectSocket } from '../socket';
// Remembered guest name, per-tab player id, and game passwords.
import { getGamePassword, getGuestName, getPlayerKey, rememberGamePassword, setGuestName } from '../playerSession';
// Loads the stylesheet for the whole game screen (Vite injects it into the page).
import './game.css';

// What every player starts with (GridGame2017 values). Restart goes back to these.
const START_SCORE = 1200;
const START_RESOURCES: ResourceState = {
  storageUnits: 1000, // battery capacity in kWh (each purchase adds 100)
  windUnits: 15, // wind turbines
  hydroUnits: 20, // hydro generators (steady power + inertia)
  customerUnits: 3, // customers (each pays $10/s and adds load)
};

// Sends a socket event and waits for the server's reply
function request<T>(s: Socket, event: string, payload: unknown): Promise<T | { ok: false; error: string }> {
  return new Promise((resolve) => {
    s.timeout(8000).emit(event, payload, (err: Error | null, res: T) => {
      resolve(err ? { ok: false, error: 'The server did not answer. Try again.' } : res);
    });
  });
}

// The server's possible answers to "join_game"
type JoinError =
  | 'not_found'
  | 'need_password'
  | 'bad_password'
  | 'bad_name'
  | 'name_taken'
  | 'full'
  | 'too_many_tries'
  | 'busy';
// admin: true means the server let you in as an admin watcher
type JoinReply = { ok: true; name: string; gameName: string; isPublic: boolean; admin?: boolean } | { ok: false; error: JoinError };

// What to tell the player for each answer.
const JOIN_MESSAGES: Record<JoinError, string> = {
  not_found: "This game doesn't exist anymore. Games close a minute after everyone leaves.",
  need_password: '',
  bad_password: 'Wrong password. Try again.',
  bad_name: 'Enter a name (1–20 characters).',
  name_taken: 'Someone in this game is already using that name.',
  full: 'This game is full.',
  too_many_tries: 'Too many wrong passwords. Go back to the lobby and try again later.',
  busy: '',
};

// The component React draws for the /game/:roomId route. "export default" lets App.tsx import it as Game.
export default function Game() {
  // Reads the game code from the URL
  const { roomId } = useParams();
  // The account name if logged in, null for guests
  const { username: account, loading: authLoading } = useAuth();

  // The live Socket.IO connection
  const [socket, setSocket] = useState<Socket | null>(null);
  // True while connected to the server; drives the Online/Offline dot in the top bar
  const [connected, setConnected] = useState(false);
  // Where we are in joining: 'joined' means the game screen is showing
  const [phase, setPhase] = useState<JoinPhase | 'joined'>('connecting');
  // Text shown on the join screen
  const [joinMessage, setJoinMessage] = useState<string | null>(null);
  // The name the server accepted for us
  const [myName, setMyName] = useState('');
  // Goes up by one every time the server accepts us into the game (first join and every reconnect),
  // so our numbers, including "tripped", are sent again straight away. After a reconnect the server
  // starts a fresh record for us, and a failed grid's clock is stopped, so nothing else would resend it
  const [joinCount, setJoinCount] = useState(0);
  // true when the server let us in as an admin: no grid of our own, the security console instead
  const [watching, setWatching] = useState(false);
  // The game's name, shown in the security console's header
  const [gameName, setGameName] = useState('');
  // Our security coverage and the attacks on our grid, as the server last sent them
  const [security, setSecurity] = useState<SecurityView>({ coveredUntil: 0, attacks: NO_ATTACKS });
  // Admins only: every grid in the game with its coverage and attacks
  const [adminPlayers, setAdminPlayers] = useState<AdminPlayer[]>([]);
  // Lets the join screen's form re-run the join attempt
  const joinRef = useRef<() => void>(() => {});
  // Everyone in this room, as last broadcast by the server
  const [players, setPlayers] = useState<PlayerData[]>([]);
  // Whether the player list is expanded. Starts open on wide screens (1440px+), collapsed on smaller ones
  const [rosterOpen, setRosterOpen] = useState(() => window.innerWidth >= 1440);
  // Which Operations tab is open. Starts on Assets, since buying is the most common action
  const [opsTab, setOpsTab] = useState<OpsTabKey>('assets');
  // Players: true while an admin is viewing our screen, so we stream frames of it (mirror.ts)
  const [mirrorOn, setMirrorOn] = useState(false);
  // Players: the next frame must be a keyframe (full chart history), and the time of the newest chart point sent
  const keyframeRef = useRef(true);
  const lastSentTRef = useRef(-1);
  // Players: what the screen shows right now, refreshed after every redraw, read by the frame timer
  const mirrorStateRef = useRef<MirrorState | null>(null);
  // Admins: whose screen we're viewing (null = the console), their mirrored screen, and any error
  const [viewing, setViewing] = useState<string | null>(null);
  const [mirror, setMirror] = useState<MirrorScreen | null>(null);
  const [viewError, setViewError] = useState<string | null>(null);
  // The same name as "viewing", for the socket listener, which can't see the newest state
  const viewingRef = useRef<string | null>(null);
  // The player's money/score. Starts at $1,200
  const [localScore, setLocalScore] = useState(START_SCORE);
  // How many seconds the game has been running
  const [secondsPassed, setSecondsPassed] = useState(0);
  // What the player owns.
  const [resources, setResources] = useState<ResourceState>(START_RESOURCES);
  // Automatic control on/off. When on, the PID controller turns the dial
  const [autoOn, setAutoOn] = useState(true);
  // Main / Sum / Rate gains (Kp / Ki / Kd). Defaults match GridGame2017
  const [gains, setGains] = useState<PidGains>({ main: 200, sum: 10, rat: 0 });
  // The dial position when automatic control is off
  const [manualDial, setManualDial] = useState(0);
  // Every contract in this game, as last sent by the server
  const [contracts, setContracts] = useState<Contract[]>([]);
  // Local clock minus server clock, so countdowns are right even if the clocks differ
  const [serverOffsetMs, setServerOffsetMs] = useState(0);
  const joined = phase === 'joined';
  // Power from running contracts. Only "active" ones count, so when the server ends a contract early
  // (the other player's grid failed) the power stops here on the next market broadcast
  const activeKw = (role: 'buyer' | 'seller') =>
    contracts.filter((c) => c.status === 'active' && c[role] === myName).reduce((sum, c) => sum + c.powerKw, 0);
  const purchasedKw = activeKw('buyer');
  const soldKw = activeKw('seller');
  // The simulation only runs for players. An admin watching has no grid
  const { sim, history, reset: resetSim } = useGridSim(joined && !watching, {
    resources,
    autoOn,
    gains,
    manualDial,
    purchasedKw,
    soldKw,
    // An admin's attacks. They work whether or not we have security coverage
    extraLoadKw: security.attacks.extraLoadKw,
    generationCutKw: security.attacks.generationCutKw,
  });
  const tripped = sim.tripped !== null;

  // Socket connection. Hooks must always run in the same order, so they all
  // sit above the roomId redirect check further down.
  useEffect(() => {
    // No room code means nothing to join. Also wait until we know if you're logged in.
    if (!roomId || authLoading) return;
    // Opens the connection to the backend server.
    const s = connectSocket();
    // Saves the connection so other code in this component can send messages on it.
    setSocket(s);

    // Asks the server to put us in this game. Runs on connect, on every reconnect, and from the join form.
    const join = () => {
      // Logged-in players use their account name; guests use the name they typed in the lobby.
      const name = account ?? getGuestName();
      if (!name) {
        setPhase('need-name');
        return;
      }
      s.timeout(10_000).emit(
        'join_game',
        { gameId: roomId, name, password: getGamePassword(roomId), playerKey: getPlayerKey() },
        (err: Error | null, res: JoinReply) => {
          if (err) {
            setPhase('ended');
            setJoinMessage('The server did not answer. Refresh the page to try again.');
            return;
          }
          if (res.ok) {
            setMyName(res.name);
            setJoinMessage(null);
            setPhase('joined');
            setJoinCount((n) => n + 1);
            // Admin watcher or normal player, and the game's name for the console header
            setWatching(res.admin === true);
            setGameName(res.gameName);
            return;
          }
          if (res.error === 'busy'){
            return;
          }
          setJoinMessage(JOIN_MESSAGES[res.error] || null);
          if (res.error === 'need_password' || res.error === 'bad_password') setPhase('need-password');
          // Guests can pick another name, account names can't change, so that's a dead end for them
          else if ((res.error === 'bad_name' || res.error === 'name_taken') && !account) setPhase('need-name');
          else setPhase('ended');
        },
      );
    };
    joinRef.current = join;

    // Runs once the connection succeeds
    s.on('connect', () => {
      // Turns the top bar's dot green
      setConnected(true);
      join();
    });
    // If the connection drops, show Offline. Socket.IO reconnects by itself and we re-join on 'connect'
    s.on('disconnect', () => setConnected(false));
    // Whenever the server broadcasts the room's player list, store it so the roster redraws
    s.on('room_players', (updated: PlayerData[]) => setPlayers(updated));
    // The game's market: all contracts plus the server's clock
    s.on('market', (m: { contracts: Contract[]; serverNow: number }) => {
      setContracts(m.contracts);
      setServerOffsetMs(Date.now() - m.serverNow);
    });
    // Our security coverage and the attacks on our grid. Sent when we join and whenever either changes
    s.on('security', (v: SecurityView & { serverNow: number }) => {
      setSecurity({ coveredUntil: v.coveredUntil, attacks: v.attacks });
      setServerOffsetMs(Date.now() - v.serverNow);
    });
    // We bought security: take the money off
    s.on('security_charge', (c: { amount: number }) => setLocalScore((prev) => prev - c.amount));
    // Admins only: every grid's security, about 4 times a second while things change
    s.on('admin_state', (a: { players: AdminPlayer[]; serverNow: number }) => {
      setAdminPlayers(a.players);
      setServerOffsetMs(Date.now() - a.serverNow);
    });
    // A contract you're part of just started: the buyer pays, the seller gets paid
    s.on('market_trade', (t: { role: 'buyer' | 'seller'; amount: number }) => {
      setLocalScore((prev) => (t.role === 'buyer' ? prev - t.amount : prev + t.amount));
    });
    // Players: an admin started viewing our screen. Send a keyframe first, then small frames
    s.on('mirror_start', () => {
      keyframeRef.current = true;
      setMirrorOn(true);
    });
    // Players: nobody is viewing any more
    s.on('mirror_stop', () => setMirrorOn(false));
    // Admins: one frame of the screen we're viewing. Frames from anyone else (left over from the
    // player we viewed before) are ignored
    s.on('mirror_frame', (m: { name: string; frame: unknown }) => {
      if (m?.name !== viewingRef.current) return;
      setMirror((prev) => applyFrame(prev, m.name, m.frame));
    });
    // The same player opened this game in another tab, so the server closed this one
    s.on('replaced', () => {
      setPhase('ended');
      setJoinMessage('You opened this game somewhere else, so this tab was disconnected.');
    });
    // Cleanup: when leaving the page, close the connection so no "ghost" player stays in the room
    return () => {
      s.removeAllListeners();
      s.disconnect();
    };
  // Re-run this effect only if the game code or login state changes
  }, [roomId, authLoading, account]);

  // Game clock: every second, add 1 to the timer and $10 per customer to the score
  // Only runs while you're in the game and your grid is up
  useEffect(() => {
    if (!joined || tripped || watching) return;
    // setInterval calls this function every 1000 ms
    const timer = setInterval(() => {
      // Adds one second. The (sec) => form uses the latest value, avoiding stale numbers
      setSecondsPassed((sec) => sec + 1);
      // Adds income: $10 for each customer the player has
      setLocalScore((prev) => prev + SIM.INCOME_PER_CUSTOMER * resources.customerUnits);
    // Fire every 1000 ms.
    }, 1000);
    // Cleanup: stop the old timer before a new one starts (or when leaving the page)
    return () => clearInterval(timer);
  // Restart the timer when the customer count changes, so income uses the new count
  }, [resources.customerUnits, joined, tripped, watching]);

  // Once a second (and whenever the score changes), send our numbers to the server so other players see them.
  // It also sends the moment the grid trips (tripped is in the list below): the server then ends every
  // running contract we're in, for us and the other player, and the seller keeps what they were paid
  useEffect(() => {
    // Only send once we're in the game and connected ("?." safely skips when socket is null).
    if (!joined || watching || !socket?.connected) return;
    socket.emit('update_state', {
      score: localScore,
      timeSeconds: secondsPassed,
      battery: sim.battery,
      frequency: sim.frequency,
      pid: gains,
      batteryCapacity: resources.storageUnits,
      tripped,
    });
  // sim is left out on purpose: it changes 10x a second, and the clock already triggers a send every second.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localScore, secondsPassed, socket, joined, watching, joinCount, tripped, gains, resources.storageUnits]);

  // Players: keep the frame timer's copy of the screen up to date. No dependency list = after every redraw
  useEffect(() => {
    mirrorStateRef.current = {
      sim,
      history,
      score: localScore,
      timeSeconds: secondsPassed,
      resources,
      autoOn,
      gains,
      manualDial,
      rosterOpen,
      opsTab,
    };
  });

  // Players: while an admin is viewing, send a frame of the screen every MIRROR_FRAME_MS
  useEffect(() => {
    if (!mirrorOn || !joined || watching || !socket) return;
    const timer = setInterval(() => {
      const state = mirrorStateRef.current;
      if (!state || !socket.connected) return;
      const h = state.history;
      const lastT = h.length ? h[h.length - 1].t : -1;
      // A keyframe when asked for one, or when the history went backwards (Restart cleared it)
      const full = keyframeRef.current || lastT < lastSentTRef.current;
      socket.emit('mirror_frame', buildFrame(state, full, lastSentTRef.current));
      keyframeRef.current = false;
      lastSentTRef.current = lastT;
    }, MIRROR_FRAME_MS);
    return () => clearInterval(timer);
  }, [mirrorOn, joined, watching, socket]);

  // Admins: tell the server whose screen we want, whenever that changes and again after a reconnect
  // (joinCount goes up), since the server forgets viewers when a connection drops
  useEffect(() => {
    if (!watching || !socket?.connected) return;
    viewingRef.current = viewing;
    setViewError(null);
    request<{ ok: boolean; error?: string }>(socket, 'admin_view', { target: viewing }).then((res) => {
      if (!res.ok) setViewError(res.error ?? 'Could not view that grid.');
    });
  }, [viewing, watching, socket, joinCount]);

  // If the URL had no room code, send the player back to the Home page. This is after all hooks on purpose.
  if (!roomId) return <Navigate to="/" replace />;

  // The join screen's form: save what was typed, then try joining again.
  const handleJoinAnswer = ({ name, password }: { name?: string; password?: string }) => {
    if (name !== undefined) setGuestName(name);
    if (password !== undefined) rememberGamePassword(roomId, password);
    setJoinMessage(null);
    setPhase('connecting');
    joinRef.current();
  };

  // Not in the game yet, show the join screen instead of the game
  if (!joined) {
    return (
      <JoinScreen
        phase={phase}
        message={joinMessage}
        defaultName={getGuestName()}
        onSubmit={handleJoinAnswer}
      />
    );
  }

  // Switching automatic control. Turning it off leaves the dial where the controller had it
  const handleToggleAuto = () => {
    if (autoOn) setManualDial(Math.round(sim.command));
    setAutoOn((on) => !on);
  };

  // Start a fresh grid after a trip: money, assets, battery and the clock go back to the start
  const handleRestart = () => {
    resetSim();
    setLocalScore(START_SCORE);
    setResources(START_RESOURCES);
    setSecondsPassed(0);
    setManualDial(0);
    // A restarted grid starts with no attacks and no coverage. The server clears its copy too
    setSecurity({ coveredUntil: 0, attacks: NO_ATTACKS });
  };

  // Market actions the server checks and records them, then tells everyone
  const handleOffer = async (offer: OfferInput) => {
    if (!socket?.connected) return 'Not connected to the server.';
    const res = await request<{ ok: boolean; error?: string }>(socket, 'market_offer', offer);
    return res.ok ? null : res.error ?? 'Could not post the offer.';
  };
  const handleAccept = async (id: string) => {
    if (!socket?.connected) return 'Not connected to the server.';
    const res = await request<{ ok: boolean; error?: string }>(socket, 'market_accept', { id });
    return res.ok ? null : res.error ?? 'Could not buy that contract.';
  };
  const handleCancel = (id: string) => {
    socket?.emit('market_cancel', { id });
  };

  // Sends a request and turns the server's answer into null (it worked) or an error message to show
  const ask = async (event: string, payload: unknown, fallback: string) => {
    if (!socket?.connected) return 'Not connected to the server.';
    const res = await request<{ ok: boolean; error?: string }>(socket, event, payload);
    return res.ok ? null : res.error ?? fallback;
  };
  // Security tab: buy 15 more minutes, or switch the attack off (only works while covered)
  const handleBuySecurity = () => ask('security_buy', {}, 'Could not buy security.');
  const handleStopAttack = () => ask('security_stop', {}, 'Could not stop the attack.');
  // Security console (admins): set one attack on one grid, or remove all of them
  const handleAttack = (target: string, kind: AttackKind, value: boolean | number) =>
    ask('admin_attack', { target, kind, value }, 'Could not change the attack.');
  const handleClearAttacks = (target: string) => ask('admin_clear', { target }, 'Could not remove the attacks.');

  // An admin watching gets the security console instead of a grid
  if (watching) {
    return (
      <AdminConsole
        roomId={roomId}
        gameName={gameName}
        adminName={myName}
        connected={connected}
        players={adminPlayers}
        serverOffsetMs={serverOffsetMs}
        onAttack={handleAttack}
        onClear={handleClearAttacks}
        // "View grid": the live mirror of one player's screen
        roster={players}
        contracts={contracts}
        viewing={viewing}
        mirror={mirror}
        viewError={viewError}
        onView={(name) => {
          // Forget the old mirror straight away, the new player's keyframe arrives in a moment
          viewingRef.current = name;
          setMirror(null);
          setViewing(name);
        }}
      />
    );
  }

  // Shared purchase helper: if the player can afford "cost", subtract it and apply "change" to their resources.
  const buy = (cost: number, change: (r: ResourceState) => ResourceState) => {
    // Only buy if the player has enough money.
    if (localScore >= cost) {
      // Takes the money
      setLocalScore((p) => p - cost);
      // Applies the purchase (for example, +1 wind unit)
      setResources(change);
    }
  };
  // A "double costs" attack makes everything in the shop cost twice as much
  const costFactor = security.attacks.doubleCosts ? 2 : 1;
  // Storage costs $100 and adds 100 battery capacity. "...r" copies all other resources unchanged.
  const handleBuyStorage = () => buy(ASSET_PRICES.storage * costFactor, (r) => ({ ...r, storageUnits: r.storageUnits + 100 }));
  // A wind turbine costs $100 and adds 1 wind unit.
  const handleBuyWind = () => buy(ASSET_PRICES.wind * costFactor, (r) => ({ ...r, windUnits: r.windUnits + 1 }));
  // A hydro generator costs $1,000 and adds 1 hydro unit.
  const handleBuyHydro = () => buy(ASSET_PRICES.hydro * costFactor, (r) => ({ ...r, hydroUnits: r.hydroUnits + 1 }));
  // Customers are free, but only allowed when score > customers x 1000 (GridGame2017 rule).
  // A new customer's demand ramps in over 10 seconds (see engine.ts).
  const handleAddCustomer = () => {
    // Checks the unlock rule.
    if (localScore > resources.customerUnits * 1000) {
      // Adds one customer
      setResources((r) => ({ ...r, customerUnits: r.customerUnits + 1 }));
    }
  };

  // Everything below is what gets drawn on screen. GridScreen.tsx draws it, the same way it draws an
  // admin's mirror of this screen
  return (
    <GridScreen
      roomId={roomId}
      connected={connected}
      players={players}
      myName={myName}
      rosterOpen={rosterOpen}
      onToggleRoster={() => setRosterOpen((o) => !o)}
      opsTab={opsTab}
      onOpsTabChange={setOpsTab}
      score={localScore}
      timeSeconds={secondsPassed}
      resources={resources}
      sim={sim}
      history={history}
      autoOn={autoOn}
      gains={gains}
      manualDial={manualDial}
      onDialChange={setManualDial}
      onGainsChange={setGains}
      onToggleAuto={handleToggleAuto}
      onBuyStorage={handleBuyStorage}
      onBuyWind={handleBuyWind}
      onBuyHydro={handleBuyHydro}
      onAddCustomer={handleAddCustomer}
      contracts={contracts}
      serverOffsetMs={serverOffsetMs}
      onOffer={handleOffer}
      onAccept={handleAccept}
      onCancel={handleCancel}
      security={security}
      onBuySecurity={handleBuySecurity}
      onStopAttack={handleStopAttack}
      costFactor={costFactor}
      onRestart={handleRestart}
    />
  );
}
