// Go to staging, on live only: asks whether to copy your live data there first.
// Staging's sign-in is kept on this device for next time, apart from yours here. Live's never leaves this site.
import * as store from './data/store.js';
import { copyData } from './data/copy.js';

const STEPS = { reading: 'Reading your live data...', copying: 'Copying to staging...', checking: 'Checking that they match...' };

const html = `
  <form>
    <div class="dialog-head">
      <h2 id="staging-title">Copy your live data first?</h2>
      <button type="button" class="dialog-x" data-cancel aria-label="Cancel" title="Cancel">×</button>
    </div>
    <p>This makes staging the same as live: tasks, settings, time, notes and imports. <strong>Everything on staging now is replaced.</strong> Live isn't changed.</p>
    <p class="dialog-note">Close staging in other tabs and on other devices first.</p>
    <fieldset data-login hidden disabled>
      <legend>Sign in to staging</legend>
      <label>Email<input name="email" type="email" autocomplete="off" required></label>
      <label>Staging password<input name="password" type="password" autocomplete="off" required></label>
      <p class="dialog-note">This device stays signed in for next time.</p>
    </fieldset>
    <p class="dialog-error" role="alert" data-error hidden></p>
    <p role="status" data-status hidden></p>
    <div class="dialog-actions">
      <button type="submit" class="primary">Copy, then go</button>
      <button type="button" class="plain" data-go>Go without copying</button>
      <button type="button" class="link" data-cancel>Cancel</button>
    </div>
  </form>`;

const warnLeaving = (e) => e.preventDefault(); // closing the page now would leave staging partly copied

/** @param {{ pending: () => number }} o  how many changes haven't reached live's database yet */
export function askGoToStaging({ pending }) {
  document.getElementById('staging-dialog')?.remove();
  const dlg = Object.assign(document.createElement('dialog'), { id: 'staging-dialog', innerHTML: html });
  dlg.setAttribute('aria-labelledby', 'staging-title');
  const $ = (sel) => dlg.querySelector(sel);
  const form = $('form');
  const login = $('[data-login]');
  const go = () => { location.href = store.otherSite; };
  let busy = false;

  const setBusy = (on, status = '') => {
    busy = on;
    for (const b of dlg.querySelectorAll('button')) b.disabled = on;
    login.disabled = on || login.hidden;
    $('[data-status]').hidden = !status;
    $('[data-status]').textContent = status;
    window[on ? 'addEventListener' : 'removeEventListener']('beforeunload', warnLeaving);
  };
  const showError = (message) => { $('[data-error]').hidden = !message; $('[data-error]').textContent = message; };
  const askLogin = async (message = '') => {
    if (!form.email.value) form.email.value = await store.userEmail().catch(() => '');
    login.hidden = false;
    setBusy(false);
    showError(message);
    (form.email.value ? form.password : form.email).focus();
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    showError('');
    const credentials = login.hidden ? null : { email: form.email.value.trim(), password: form.password.value };
    setBusy(true, STEPS.reading);
    try {
      const unsent = pending();
      if (unsent) throw new Error(`${unsent} change${unsent === 1 ? ' hasn\'t' : 's haven\'t'} been saved to live yet. Check your connection, then try again.`);
      if (credentials) {
        await store.signInToStaging(credentials.email, credentials.password);
        form.password.value = '';
        login.hidden = true;
      }
      const sites = await store.copySites();
      if (!sites) { await askLogin(); return; }
      await copyData({ ...sites, onProgress: ({ step }) => { $('[data-status]').textContent = STEPS[step]; } });
      setBusy(true, 'Done. Opening staging...');
      window.removeEventListener('beforeunload', warnLeaving);
      go();
    } catch (err) {
      if (err.status === 401 && err.site === 'Staging') { // that sign-in no longer works there
        await store.forgetStaging();
        await askLogin('Sign in to staging again.');
        return;
      }
      setBusy(false);
      showError(err.message);
    }
  });
  dlg.addEventListener('click', (e) => {
    if (busy) return;
    if (e.target.closest('[data-cancel]')) dlg.close();
    else if (e.target.closest('[data-go]')) go();
  });
  dlg.addEventListener('cancel', (e) => { if (busy) e.preventDefault(); }); // Esc
  dlg.addEventListener('close', () => { if (!busy) dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  $('.primary').focus();
}
