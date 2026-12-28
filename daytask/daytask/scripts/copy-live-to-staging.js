// Makes staging's data the same as live's, from a terminal. Go to staging in the app does the same.
//
//   npm run staging:copy        (asks for your live and staging sign-ins; nothing is saved)
//
// The copying itself is web/js/data/copy.js: live is only read, and everything on staging is replaced.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { configFor } from '../web/config.js';
import { copyData, signIn, signOut } from '../web/js/data/copy.js';

/** Sign in to both, copy, and sign out again. live / staging: the two blocks in web/config.js. */
export async function copyLiveToStaging({ live, staging, liveLogin, stagingLogin, ...options }) {
  const opened = [];
  try {
    for (const [config, login] of [[live, liveLogin], [staging, stagingLogin]]) opened.push(await signIn(config, login));
    return await copyData({ from: opened[0], to: opened[1], ...options });
  } finally {
    await Promise.all(opened.map(signOut));
  }
}

/** Asks in the terminal. Passwords aren't shown as you type. */
export function prompter({ input = process.stdin, output = process.stdout, terminal = output.isTTY } = {}) {
  let hidden = false;
  const screen = new Writable({ write(chunk, enc, done) { if (!hidden) output.write(chunk, enc); done(); } });
  const rl = createInterface({ input, output: screen, terminal, historySize: 0 });
  return {
    rl,
    ask: async (question) => (await rl.question(question)).trim(),
    async password(question) {
      output.write(question);
      hidden = true;
      try { return await rl.question(''); } finally { hidden = false; output.write('\n'); }
    },
  };
}

async function main() {
  const live = configFor('');
  const staging = configFor('staging.');
  const { rl, ask, password } = prompter();
  let finished = false;
  rl.on('close', () => { if (!finished) { console.log('\nStopped.'); process.exit(1); } }); // Ctrl+C
  try {
    console.log('Copies your DayTask data from live to staging. Live is only read.\nClose staging everywhere first (browser, phone and desktop app).\n');
    const liveEmail = await ask('Live email: ');
    const livePassword = await password('Live password (hidden): ');
    const stagingEmail = (await ask(`Staging email (Enter for ${liveEmail}): `)) || liveEmail;
    const stagingPassword = await password('Staging password (hidden): ');
    console.log('\nReading...');
    const done = await copyLiveToStaging({
      live, staging,
      onProgress: ({ step, table, rows }) => { if (step === 'copying') console.log(`  ${table}: ${rows}`); },
      liveLogin: { email: liveEmail, password: livePassword },
      stagingLogin: { email: stagingEmail, password: stagingPassword },
      confirm: async (counts) => {
        console.table(Object.fromEntries(counts.map((c) => [c.table, { 'to copy from live': c.live, 'on staging now': c.staging }])));
        const yes = /^y(es)?$/i.test(await ask('Replace everything on staging with the live data? (yes/no): '));
        if (yes) console.log('Copying...');
        return yes;
      },
    });
    console.log(done ? `\nDone. Staging matches live: ${staging.site}` : '\nNothing was changed.');
  } catch (err) {
    console.error(`\n${err.message}`);
    process.exitCode = 1;
  } finally {
    finished = true;
    rl.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
