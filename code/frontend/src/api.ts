// Small helpers for the /api/games routes.
// This file wraps one fetch request, "create a game" POST /api/games handled by games.ts on the server in a function that's easy to use
// Lobby.tsx calls createGame() and gets back either { id } or { error }

import { API_URL } from './AuthContext';

// One row in the "Active games" list (matches GameSummary in backend/src/games.ts
export interface GameSummary {
  id: string;
  name: string;
  host: string;
  isPublic: boolean;
  playerCount: number;
  maxPlayers: number | null; // null = no limit
  players: string[];
  createdAt: number;
}

// What Lobby.tsx sends when creating a game, the body of the POST request
export interface NewGame {
  name: string;
  hostName: string;
  isPublic: boolean;
  password?: string;
}

// Leaderboard.tsx defines what a row lookslike
export interface LeaderboardEntry {
  name: string;
  highScore: number;
  highScoreTime: number;
  // The id of the high score game, so an admin can delete exactly that game
  highScoreId: string;
  totalEarned: number;
  longestSurvived: number;
  gamesPlayed: number;
}

// Asks the server for every player's leaderboard stats (GET /api/leaderboard in backend/src/leaderboard.ts)
// period, 'all' = every game ever, 'week' = the last 7 days, 'today' = since midnight
// Returns the list of players, or { error } if the server can't be reached
export async function getLeaderboard(period: 'all' | 'week' | 'today'): Promise<LeaderboardEntry[] | { error: string }> {
  try {
    const res = await fetch(`${API_URL}/api/leaderboard?period=${period}`, { credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    // Array.isArray checks the reply really has a list before we use it
    if (res.ok && Array.isArray(data.entries)) return data.entries as LeaderboardEntry[];
    return { error: data.error ?? 'Could not load the leaderboards' };
  } catch {
    return { error: 'Cannot reach the server' };
  }
}

// Admins only (the server checks): the two trash-icon actions on the Leaderboards page
// Each returns how many games were deleted, or { error }
async function deleteFromLeaderboard(path: string): Promise<{ deleted: number } | { error: string }> {
  try {
    const res = await fetch(`${API_URL}/api/leaderboard/${path}`, { method: 'DELETE', credentials: 'include' });
    const data = await res.json().catch(() => ({}));
    if (res.ok && typeof data.deleted === 'number') return { deleted: data.deleted };
    return { error: data.error ?? 'Could not delete the score' };
  } catch {
    return { error: 'Cannot reach the server' };
  }
}
// Delete one saved game (a player's high score game). Their next best game becomes their high score
export const deleteLeaderboardGame = (id: string) => deleteFromLeaderboard(`games/${encodeURIComponent(id)}`);
// Delete every game a player has in the period the page is showing
export const deleteLeaderboardPlayer = (username: string, period: 'all' | 'week' | 'today') =>
  deleteFromLeaderboard(`players/${encodeURIComponent(username)}?period=${period}`);


// Creates a game on the server
// It returns a Promise
// Lobby.tsx checks which one it got with, if ('error' in result)
export async function createGame(game: NewGame): Promise<{ id: string } | { error: string }> {
  try {
    const res = await fetch(`${API_URL}/api/games`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(game),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && typeof data.id === 'string') return { id: data.id };
    return { error: data.error ?? 'Could not create the game' };
  } catch {
    return { error: 'Cannot reach the server' };
  }
}
