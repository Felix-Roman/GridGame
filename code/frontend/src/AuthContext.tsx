// =============================================================================
// AuthContext.tsx
// The browser side of the account system. It keeps track of WHO is logged in
// and it shares this with every page, plus the functions to log in, sign up and log out
// =============================================================================

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
export const API_URL: string = import.meta.env.VITE_API_URL ?? '';

// A sign-up waiting for the code we emailed. The account does not exist yet
export interface PendingSignup {
  // Sent back with the code so the server knows which sign-up it belongs to
  signupId: string;
  // Where the code went (lowercase)
  email: string;
  // Seconds until the code stops working (600 = 10 minutes)
  expiresInS: number;
  // Seconds until "Send a new code" may be pressed
  resendInS: number;
}

// What verifySignup and resendCode answer when something goes wrong.
// restart = the sign-up is gone (expired, too many wrong codes), so go back to the first step
export interface SignupError {
  error: string;
  restart?: boolean;
  // Seconds to wait before asking for another code
  retryInS?: number;
}

// The shape of what the context provides orwhat useAuth() returns
interface AuthCtx {
  // username, or null if they are a guest or logged out
  username: string | null;
  // true for admin accounts. Only changes what the lobby shows (Watch buttons); the game server checks again itself
  isAdmin: boolean;
  // true until the first "who am I?" check finishes. Pages wait on this so they don't
  // wrongly treat you as logged out for a split second on page load
  loading: boolean;
  login: (u: string, p: string) => Promise<string | null>;
  // Sign-up step 1: username, email, password. The server emails a code.
  // Returns the waiting sign-up, or the error text to show
  register: (u: string, e: string, p: string) => Promise<PendingSignup | string>;
  // Sign-up step 2: the code from the email. Creates the account and logs in. Returns null on success
  verifySignup: (signupId: string, code: string) => Promise<SignupError | null>;
  // Email a fresh code. Returns the new resend wait in seconds, or an error
  resendCode: (signupId: string) => Promise<{ resendInS: number } | SignupError>;
  // Log out
  logout: () => Promise<void>;
}
// Create the shared value. The starting value doesn't matter because AuthProvider always supplies the real one
// "null!" tells TypeScript "trust me, this won't actually be null when used"
const Ctx = createContext<AuthCtx>(null!);
// The hook pages use
export const useAuth = () => useContext(Ctx);

// A shared helper for the POST requests /api/auth/login, /register, /register/verify, /register/resend, /logout
async function post(path: string, body?: object) {
  // fetch throws if the server can't be reached
  try {
    // Send the request and wait for the reply
    const res = await fetch(`${API_URL}/api/auth/${path}`, {
      method: 'POST',
      // Without this, the browser would ignore the Set-Cookie in the reply, and logging in wouldn't stick
      credentials: 'include',
      // The body needs to be JSON
      headers: { 'Content-Type': 'application/json' },
      // Turn the object into JSON text, or send no body at all if there isn't one
      body: body ? JSON.stringify(body) : undefined,
    });
    return { ok: res.ok, data: await res.json().catch(() => ({})) };
  // The server couldn't be reached at all
  } catch {
    // Same shape as a normal failure so the callers don't need a special case
    return { ok: false, data: { error: 'Cannot reach the server' } };
  }
}

// The component that holds the login state and shares it. App.tsx wraps the whole app in it.
// "children" = whatever is placed between <AuthProvider> and </AuthProvider> (the routes and pages).
export function AuthProvider({ children }: { children: ReactNode }) {
  // Who's logged in (null = nobody yet).
  const [username, setUsername] = useState<string | null>(null);
  // Is that account an admin
  const [isAdmin, setIsAdmin] = useState(false);
  // Starts true: we don't know yet until the server answers.
  const [loading, setLoading] = useState(true);

  // On page load, ask the server "who am I?". If the login cookie from an earlier visit is still valid
  // you're logged in without typing anything. The empty [] at the end means "run this only once"
  useEffect(() => {
    // GET /api/auth/me, sending the cookie. This uses .then() chains instead of await;
    // they do the same job: each .then runs when the previous step finishes
    fetch(`${API_URL}/api/auth/me`, { credentials: 'include' })
      // If the reply is OK, read its JSON; otherwise carry on with null
      .then((r) => (r.ok ? r.json() : null))
      // The server answers { username: "michael", isAdmin: false } or { username: null } (guest). "d?." handles d being null
      .then((d) => {
        setUsername(d?.username ?? null);
        setIsAdmin(d?.isAdmin === true);
      })
      // Any failure (server down, bad reply): treat as logged out
      .catch(() => {
        setUsername(null);
        setIsAdmin(false);
      })
      // Whatever happened, the check is finished, so pages can stop waiting
      .finally(() => setLoading(false));
  }, []);

  // Log in
  const login = async (u: string, p: string) => {
    // Send the username and password
    const { ok, data } = await post('login', { username: u, password: p });
    // Success, remember the name and whether it's an admin
    if (ok) {
      setUsername(data.username);
      setIsAdmin(data.isAdmin === true);
    }
    // null for success otherwise the server's message, or a generic one
    return ok ? null : data.error ?? 'Login failed';
  };
  // Sign-up step 1. The server checks the details and emails a code; you are NOT logged in yet
  const register = async (u: string, e: string, p: string): Promise<PendingSignup | string> => {
    const { ok, data } = await post('register', { username: u, email: e, password: p });
    if (ok && typeof data.signupId === 'string') return data as PendingSignup;
    return data.error ?? 'Sign-up failed';
  };
  // Sign-up step 2. A right code creates the account, and the server logs you in straight away
  const verifySignup = async (signupId: string, code: string): Promise<SignupError | null> => {
    const { ok, data } = await post('register/verify', { signupId, code });
    if (ok) {
      setUsername(data.username);
      // New accounts are never admins
      setIsAdmin(false);
      return null;
    }
    return { error: data.error ?? 'Could not check the code', restart: data.restart === true };
  };
  // "Send a new code". The old code stops working
  const resendCode = async (signupId: string): Promise<{ resendInS: number } | SignupError> => {
    const { ok, data } = await post('register/resend', { signupId });
    if (ok) return { resendInS: typeof data.resendInS === 'number' ? data.resendInS : 60 };
    return {
      error: data.error ?? 'Could not send a new code',
      restart: data.restart === true,
      retryInS: typeof data.retryInS === 'number' ? data.retryInS : undefined,
    };
  };
  // Log out: ask the server to delete the cookie, then forget the name here
  const logout = async () => {
    // Wait for the server
    await post('logout');
    // Everyone using useAuth() now sees you as a guest
    setUsername(null);
    setIsAdmin(false);
  };

  // Share the state and the functions with everything inside, then draw the children
  return (
    <Ctx.Provider value={{ username, isAdmin, loading, login, register, verifySignup, resendCode, logout }}>
      {children}
    </Ctx.Provider>
  );
}