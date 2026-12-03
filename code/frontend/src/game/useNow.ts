// =============================================================================
// useNow.ts
// A tiny hook that gives the current time and redraws the component every "everyMs" milliseconds.
// The Security tab and the admin console use it so "12:34 left" counts down on its own.
// =============================================================================
import { useEffect, useState } from 'react';

// Returns Date.now(), refreshed every everyMs (default once a second)
export function useNow(everyMs = 1000): number {
  // The time at the last redraw. "Date.now" (no brackets) lets React call it only once, for the first value
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    // Ask for a redraw with the new time every everyMs
    const id = setInterval(() => setNow(Date.now()), everyMs);
    // Stop when the component goes away
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}

// Seconds left until a SERVER time, using offsetMs = your clock minus the server's clock. Never below 0
export const secondsUntil = (serverTimeMs: number, offsetMs: number, now: number) =>
  Math.max(0, Math.ceil((serverTimeMs + offsetMs - now) / 1000));

// 754 -> "12:34", 3725 -> "1:02:05"
export function formatCountdown(totalSeconds: number) {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const pad = (n: number) => n.toString().padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
