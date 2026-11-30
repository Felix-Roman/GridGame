// =============================================================================
// CreateAccount.tsx
// The sign-up page at /CreateAccountForm. Two steps:
//   1. Username, email, password -> the server emails a 6-digit code
//   2. Type the code -> the server creates the account and logs you in
// The account only exists once step 2 succeeds.
//
// This page never handles passwords beyond typing them
// it doesn't store, hash, or check them. That's all done on the server
// =============================================================================

import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth, type PendingSignup } from '../AuthContext';
import './LoginForm.css';

export default function CreateAccount() {
  // What's typed in each box, they all start empty
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // The sign-up waiting for its code, or null while still on step 1
  const [pending, setPending] = useState<PendingSignup | null>(null);
  // The code typed on step 2
  const [code, setCode] = useState('');
  // Seconds until "Send a new code" can be pressed again
  const [resendIn, setResendIn] = useState(0);
  // The red error message, or null when there isn't one
  const [error, setError] = useState<string | null>(null);
  // A neutral message, like "New code sent"
  const [notice, setNotice] = useState<string | null>(null);
  // true while waiting for the server, so the buttons can't be double-clicked
  const [busy, setBusy] = useState(false);
  // The sign-up functions from the shared auth system
  const { register, verifySignup, resendCode } = useAuth();
  // A function that moves to another page
  const navigate = useNavigate();

  // Count the resend wait down by one every second until it reaches 0
  useEffect(() => {
    if (resendIn <= 0) return;
    const timer = setTimeout(() => setResendIn((s) => s - 1), 1000);
    // Cancel the timer if the page closes or the value changes first
    return () => clearTimeout(timer);
  }, [resendIn]);

  // Back to step 1, keeping what was typed, optionally with an error message
  const backToDetails = (message: string | null) => {
    setPending(null);
    setCode('');
    setNotice(null);
    setError(message);
  };

  // Step 1: send the details. On success the server has emailed a code
  const handleDetails = async (e: FormEvent) => {
    // Stop the browser's default behavior of reloading the page
    e.preventDefault();
    setError(null);
    setBusy(true);
    const result = await register(username, email, password);
    setBusy(false);
    // A string is an error message
    if (typeof result === 'string') {
      setError(result);
      return;
    }
    // Move to step 2
    setPending(result);
    setCode('');
    setNotice(null);
    setResendIn(result.resendInS);
  };

  // Step 2: send the code. On success the account exists and you're logged in
  const handleCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!pending) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    const result = await verifySignup(pending.signupId, code);
    setBusy(false);
    // null means success: go to the account page
    if (!result) {
      navigate('/Account');
      return;
    }
    // The sign-up is gone (expired, too many wrong codes): start over from step 1
    if (result.restart) backToDetails(result.error);
    // Wrong code: stay here and try again
    else setError(result.error);
  };

  // "Send a new code"
  const handleResend = async () => {
    if (!pending) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    const result = await resendCode(pending.signupId);
    setBusy(false);
    if ('resendInS' in result) {
      setResendIn(result.resendInS);
      setCode('');
      setNotice(`A new code is on its way to ${pending.email}.`);
      return;
    }
    if (result.restart) {
      backToDetails(result.error);
      return;
    }
    setError(result.error);
    if (result.retryInS) setResendIn(result.retryInS);
  };

  // ---- Step 2: enter the code ----
  if (pending) {
    return (
      <div className="wrapper">
        <form onSubmit={handleCode}>
          <h2>Check your email</h2>
          <p className="form-note">
            We sent a 6-digit code to <strong>{pending.email}</strong>. It expires in{' '}
            {Math.round(pending.expiresInS / 60)} minutes. Check your spam folder if it isn't there.
          </p>
          {error && <p className="form-error" role="alert">{error}</p>}
          {notice && <p className="form-note" role="status">{notice}</p>}
          <input
            className="code-input"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            aria-label="Verification code"
            placeholder="000000"
            value={code}
            // Keep digits only, at most 6
            onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
            pattern="\d{6}"
            title="The 6-digit code from the email"
            autoFocus
            required
          />
          <button type="submit" disabled={busy || code.length !== 6}>
            {busy ? 'Checking…' : 'Verify and create account'}
          </button>
          <button type="button" className="secondary" onClick={handleResend} disabled={busy || resendIn > 0}>
            {resendIn > 0 ? `Send a new code (${resendIn}s)` : 'Send a new code'}
          </button>
          <p className="form-links">
            <button type="button" className="link-button" onClick={() => backToDetails(null)}>
              Use a different email
            </button>{' '}
            · <Link to="/">Back to home</Link>
          </p>
        </form>
      </div>
    );
  }

  // ---- Step 1: the details ----
  return (
    <div className="wrapper">
      <form onSubmit={handleDetails}>
        <h2>Create Account</h2>
        {error && <p className="form-error" role="alert">{error}</p>}
        <input
          type="text"
          placeholder="Username (3–20 characters)"
          autoComplete="username"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          minLength={3}
          maxLength={20}
          pattern="[A-Za-z0-9_\-]{3,20}"
          title="3–20 letters, numbers, _ or -"
          required
        />
        <input
          type="email"
          placeholder="Email"
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          required
        />
        <input
          type="password"
          placeholder="Password (8+ characters)"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          minLength={8}
          maxLength={72}
          required
        />
        <p className="form-note">We'll email you a code to confirm the address.</p>
        <button type="submit" disabled={busy}>{busy ? 'Sending code…' : 'Create Account'}</button>
        <p className="form-links">
          Already have one? <Link to="/LoginForm">Log in</Link> · <Link to="/">Back to home</Link>
        </p>
      </form>
    </div>
  );
}
