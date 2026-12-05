// =============================================================================
// makeAdmin.ts
// A small command you run by hand on the server to turn an account into an admin (or back).
// It isn't part of the website, so nobody can make themselves an admin from a browser.
//
// Run it from the backend folder (MongoDB must be running, same .env as the server):
//   npm run make-admin -- michael            make "michael" an admin
//   npm run make-admin -- michael --remove   make "michael" a normal player again
//   npm run make-admin -- --list             show every admin
// The "--" tells npm to hand the words after it to this script.
//
// The change takes effect the next time that person opens a game page (the server checks the
// role when a game connection opens), and their next visit to the lobby shows the Watch buttons.
// =============================================================================
import mongoose from 'mongoose';
import { connectDB } from './db';
import { User } from './models/User';

// The words typed after "--". process.argv is [node, script, ...words]
const args = process.argv.slice(2);
const remove = args.includes('--remove');
const list = args.includes('--list');
// The first word that isn't an option is the username
const username = args.find((a) => !a.startsWith('--'));

async function main() {
  // Nothing useful typed: show how to use it
  if (!list && !username) {
    console.log('Usage:');
    console.log('  npm run make-admin -- <username>            make an account an admin');
    console.log('  npm run make-admin -- <username> --remove   make it a normal player again');
    console.log('  npm run make-admin -- --list                show every admin');
    process.exitCode = 1;
    return;
  }

  await connectDB();

  if (list) {
    const admins = await User.find({ role: 'admin' }).select('username').lean();
    console.log(admins.length ? `Admins: ${admins.map((a) => a.username).join(', ')}` : 'There are no admins yet.');
    return;
  }

  // Usernames are matched exactly, the same way logging in does
  const user = await User.findOne({ username });
  if (!user) {
    // Maybe it was typed with different capitals, so suggest the real spelling
    const escaped = username!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const close = await User.findOne({ username: new RegExp(`^${escaped}$`, 'i') }).select('username').lean();
    console.log(`No account named "${username}".${close ? ` Did you mean "${close.username}"?` : ''}`);
    process.exitCode = 1;
    return;
  }

  user.set('role', remove ? 'player' : 'admin');
  await user.save();
  console.log(remove ? `${user.username} is now a normal player.` : `${user.username} is now an admin.`);
}

main()
  .catch((err) => {
    console.error((err as Error).message);
    process.exitCode = 1;
  })
  // Close the database connection so the command ends instead of waiting forever
  .finally(() => mongoose.disconnect());
