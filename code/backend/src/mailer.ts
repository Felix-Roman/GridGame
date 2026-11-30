// =============================================================================
// mailer.ts
// Sends the sign-up verification emails through Gmail with Nodemailer.
//
// It logs in to the Gmail account in GMAIL_USER (gridgameadmin@gmail.com) with a
// Google "App Password" in GMAIL_APP_PASSWORD. That is a 16-character password
// Google makes for one app; it is NOT the account's normal password, and it only
// exists once the account has 2-Step Verification turned on.
//
// No App Password in .env? On a development PC the code is printed in the server
// terminal instead, so teammates can still make accounts without the Gmail login.
// With NODE_ENV=production that is refused and sign-up fails, so codes never end up in logs.
//
// Gmail allows about 500 recipients a day on a normal account, which is plenty here.
//
// CERTIFICATES: the connection to Gmail is encrypted, and Node checks Gmail's certificate.
// Antivirus "mail shield" / "scan encrypted connections" features (Avast, AVG, Kaspersky, ESET...)
// and some school or company networks sit in the middle of that connection and show their own
// certificate. They add their own root certificate to Windows, which browsers trust but Node,
// by default, does not: that gives "self-signed certificate in certificate chain".
// So for this connection we trust Node's built-in list PLUS the operating system's list,
// the same certificates the browser trusts. Checking stays on; it is never turned off.
// =============================================================================

// Node's built-in TLS (encryption) library, used here only to read the trusted certificate lists
import tls from 'tls';
// Nodemailer is the library that talks to mail servers (SMTP) for us
import nodemailer from 'nodemailer';
import { config } from './config';

// Node's own trusted root certificates plus the operating system's (Windows: Trusted Root
// Certification Authorities). undefined on Node versions before 22.15, where Nodemailer just
// uses Node's defaults
function trustedRoots(): string[] | undefined {
  if (typeof tls.getCACertificates !== 'function') return undefined;
  try {
    // A Set removes the certificates that appear in both lists
    return [...new Set([...tls.getCACertificates('default'), ...tls.getCACertificates('system')])];
  } catch {
    return undefined;
  }
}

// The connection settings. service: 'gmail' fills in Gmail's server, port and encryption.
// null when the App Password isn't set (see sendVerificationCode for what happens then)
const transporter =
  config.gmailUser && config.gmailAppPassword
    ? nodemailer.createTransport({
        service: 'gmail',
        auth: { user: config.gmailUser, pass: config.gmailAppPassword },
        // Which root certificates to accept for Gmail's certificate (see CERTIFICATES above)
        tls: { ca: trustedRoots() },
      })
    : null;

// Turns a Nodemailer error into a hint about the real cause, for the server terminal
export function explainMailError(err: unknown): string {
  const e = err as { code?: string; responseCode?: number; message?: string };
  const message = e?.message ?? String(err);
  // Something replaced Gmail's certificate on the way (see CERTIFICATES at the top of this file)
  if (/certificate|CERT_/i.test(message) || /CERT/.test(e?.code ?? '')) {
    return (
      'Something on this PC or network is intercepting the encrypted connection to smtp.gmail.com ' +
      '(often antivirus email scanning). Turn off its email / encrypted-connection scanning or add an ' +
      'exception for node.exe, then restart the server. This is not a password problem.'
    );
  }
  // Gmail answered and refused the login (535 = "username and password not accepted")
  if (e?.code === 'EAUTH' || e?.responseCode === 535) {
    return 'Gmail refused the login. GMAIL_APP_PASSWORD must be a 16-character App Password, not the normal Gmail password.';
  }
  // Never reached Gmail at all
  if (['ECONNECTION', 'ETIMEDOUT', 'EDNS', 'ESOCKET'].includes(e?.code ?? '')) {
    return 'Could not reach smtp.gmail.com on port 465. Check the internet connection and any firewall.';
  }
  return 'See the error above.';
}

// Usernames are already limited to letters, numbers, _ and -, but escape anyway before putting text in HTML
const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c] ?? c);

// Called once when the server starts: logs in to Gmail to check the settings, and says what it found.
// It never stops the server, so a mail problem doesn't take the whole game down
export async function checkMailer(): Promise<void> {
  if (!transporter) {
    if (config.isProduction) {
      console.warn('[mail] GMAIL_USER / GMAIL_APP_PASSWORD are not set, so sign-up will fail.');
    } else {
      console.warn('[mail] GMAIL_APP_PASSWORD is not set: verification codes will be printed here instead of emailed.');
    }
    return;
  }
  try {
    await transporter.verify();
    console.log(`[mail] Gmail ready, sending as ${config.gmailUser}`);
  } catch (err) {
    console.error(`[mail] Could not connect to Gmail as ${config.gmailUser}: ${(err as Error).message}`);
    console.error(`[mail] ${explainMailError(err)}`);
  }
}

// Email a sign-up code. Throws if the email couldn't be sent, so the caller can tell the player
export async function sendVerificationCode(to: string, code: string, username: string, minutes: number): Promise<void> {
  if (!transporter) {
    if (config.isProduction) throw new Error('Email is not set up (GMAIL_USER / GMAIL_APP_PASSWORD)');
    console.log(`[mail] Code for ${username} <${to}>: ${code}  (printed because GMAIL_APP_PASSWORD is not set)`);
    return;
  }
  const name = escapeHtml(username);
  await transporter.sendMail({
    // Gmail always sends from the logged-in account, so the address part must be GMAIL_USER
    from: config.mailFrom || `GridGame <${config.gmailUser}>`,
    to,
    // The code in the subject lets people read it straight from the notification
    subject: `${code} is your GridGame verification code`,
    // A plain-text version for mail apps that don't show HTML
    text:
      `Hi ${username},\n\n` +
      `Your GridGame verification code is ${code}\n` +
      `It expires in ${minutes} minutes.\n\n` +
      `If you didn't try to create a GridGame account, you can ignore this email.`,
    html:
      `<p>Hi ${name},</p>` +
      `<p>Your GridGame verification code is</p>` +
      `<p style="font-size:28px;font-weight:bold;letter-spacing:6px;font-family:monospace">${code}</p>` +
      `<p>It expires in ${minutes} minutes.</p>` +
      `<p style="color:#64748b">If you didn't try to create a GridGame account, you can ignore this email.</p>`,
  });
}
