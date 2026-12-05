// =============================================================================
// pendingSignups.ts
// Sign-ups that are waiting for their email code.
//
// Nothing in here is in MongoDB. A new account is only written to the database
// (auth.ts, POST /api/auth/register/verify) once the right code comes back.
// Until then the sign-up lives in this server's memory for up to 10 minutes.
// If the server restarts, sign-ups in progress are lost and the player just starts again.
//
// The code itself is never stored, only a SHA-256 hash of it (the same idea as passwords),
// and the password is already a bcrypt hash before it gets here.
// =============================================================================

// Node's built-in crypto library: secure random numbers and hashing
import crypto from 'crypto';

// A code works for 10 minutes after it is sent
export const CODE_TTL_MS = 10 * 60 * 1000;
// At most one email per minute for each sign-up, so nobody can flood an inbox
export const RESEND_COOLDOWN_MS = 60 * 1000;
// Wrong codes allowed before the sign-up is thrown away. 5 guesses out of 1,000,000 codes
export const MAX_ATTEMPTS = 5;
// The most sign-ups that can wait at once, which protects the server's memory from sign-up spam
const MAX_PENDING = 1000;

// One sign-up waiting for its code
export interface PendingSignup {
  // Random id the browser sends back with the code, so the code is matched to the right sign-up
  id: string;
  username: string;
  // Always lowercase, like the User model stores it
  email: string;
  // bcrypt hash of the password. The password itself is never kept
  passwordHash: string;
  // SHA-256 of the code
  codeHash: string;
  // When the code stops working (milliseconds since 1970, like Date.now())
  expiresAt: number;
  // When the last email went out, for the resend cooldown
  sentAt: number;
  // Wrong codes so far for the current code
  attempts: number;
}

// Every waiting sign-up, looked up by id
const pending = new Map<string, PendingSignup>();

// A random 6-digit code from 000000 to 999999
// crypto.randomInt is a secure random source, unlike Math.random which can be predicted
export function makeCode(): string {
  return crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
}

// Hash a code together with its sign-up id, so the same code in two sign-ups hashes differently
function hashCode(id: string, code: string): string {
  return crypto.createHash('sha256').update(`${id}:${code}`).digest('hex');
}

// Throw away every sign-up whose code has expired
function removeExpired(now: number) {
  for (const [id, p] of pending) {
    if (p.expiresAt <= now) pending.delete(id);
  }
}

// Clean up once a minute. unref() means this timer never keeps the server running on its own
setInterval(() => removeExpired(Date.now()), 60 * 1000).unref();

// What startSignup() can answer
export type StartResult =
  | { ok: true; id: string; code: string }
  // This email asked for a code less than a minute ago
  | { ok: false; reason: 'cooldown'; retryInS: number }
  // Someone else is signing up with this username right now
  | { ok: false; reason: 'username_pending' }
  // Too many sign-ups waiting on the whole server
  | { ok: false; reason: 'busy' };

// Start a sign-up and make its first code. The caller emails the code.
// Starting again with the same email replaces the old sign-up (a new code, the old one stops working)
export function startSignup(username: string, email: string, passwordHash: string, now = Date.now()): StartResult {
  removeExpired(now);
  for (const [id, p] of pending) {
    if (p.email === email) {
      // The same person starting over: allowed, but not more than once a minute
      const wait = p.sentAt + RESEND_COOLDOWN_MS - now;
      if (wait > 0) return { ok: false, reason: 'cooldown', retryInS: Math.ceil(wait / 1000) };
      pending.delete(id);
    } else if (p.username === username) {
      // A different email wants the same username: the first one gets 10 minutes to finish
      return { ok: false, reason: 'username_pending' };
    }
  }
  if (pending.size >= MAX_PENDING) return { ok: false, reason: 'busy' };

  // 16 random bytes = 32 hex characters, far too many to guess
  const id = crypto.randomBytes(16).toString('hex');
  const code = makeCode();
  pending.set(id, {
    id,
    username,
    email,
    passwordHash,
    codeHash: hashCode(id, code),
    expiresAt: now + CODE_TTL_MS,
    sentAt: now,
    attempts: 0,
  });
  return { ok: true, id, code };
}

// What checkCode() can answer
export type CheckResult =
  | { ok: true; signup: PendingSignup }
  // No such sign-up, or its code has expired
  | { ok: false; reason: 'missing' }
  // Wrong code, but there are tries left
  | { ok: false; reason: 'wrong'; attemptsLeft: number }
  // Too many wrong codes: the sign-up has been thrown away
  | { ok: false; reason: 'locked' };

// Check a typed code. A correct code does NOT remove the sign-up yet:
// auth.ts calls finishSignup() after the account is safely in the database
export function checkCode(id: string, code: string, now = Date.now()): CheckResult {
  const p = pending.get(id);
  if (!p || p.expiresAt <= now) {
    pending.delete(id);
    return { ok: false, reason: 'missing' };
  }
  // timingSafeEqual takes the same time whether the first or the last character differs,
  // so an attacker can't learn anything from how long the check takes
  const typed = Buffer.from(hashCode(id, code), 'hex');
  const stored = Buffer.from(p.codeHash, 'hex');
  if (crypto.timingSafeEqual(typed, stored)) return { ok: true, signup: p };

  p.attempts += 1;
  if (p.attempts >= MAX_ATTEMPTS) {
    pending.delete(id);
    return { ok: false, reason: 'locked' };
  }
  return { ok: false, reason: 'wrong', attemptsLeft: MAX_ATTEMPTS - p.attempts };
}

// What newCodeFor() can answer
export type ResendResult =
  | { ok: true; code: string; email: string; username: string }
  | { ok: false; reason: 'missing' }
  | { ok: false; reason: 'cooldown'; retryInS: number };

// Make a fresh code for a waiting sign-up (the "Send a new code" button). The old code stops working
export function newCodeFor(id: string, now = Date.now()): ResendResult {
  const p = pending.get(id);
  if (!p || p.expiresAt <= now) {
    pending.delete(id);
    return { ok: false, reason: 'missing' };
  }
  const wait = p.sentAt + RESEND_COOLDOWN_MS - now;
  if (wait > 0) return { ok: false, reason: 'cooldown', retryInS: Math.ceil(wait / 1000) };

  const code = makeCode();
  p.codeHash = hashCode(id, code);
  p.sentAt = now;
  p.expiresAt = now + CODE_TTL_MS;
  p.attempts = 0;
  return { ok: true, code, email: p.email, username: p.username };
}

// Remove a sign-up: after the account is created, or when its email could not be sent
export function dropSignup(id: string) {
  pending.delete(id);
}

// How many sign-ups are waiting (used by the tests)
export function pendingCount(): number {
  return pending.size;
}
