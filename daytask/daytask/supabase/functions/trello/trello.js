// Trello and Everhour calls for the `trello` Edge Function (index.ts).
//
// Reading a card uses Trello's REST API with your API key and token. Time goes to Everhour, the
// Time Tracking Power-Up on your Trello boards: Everhour knows each Trello card as the task
// "tr:<card id>", and its "Add time" call (POST /time) keeps one record per person, task and day,
// so sending a day again replaces that day's time instead of adding to it.
// API docs: https://developer.atlassian.com/cloud/trello/rest/ and https://developers.everhour.com/
//
// Plain JavaScript (no Deno or Node APIs), with fetch injected, so tests/trello.test.js can run it
// against fake Trello and Everhour servers.

export const TRELLO_BASE = 'https://api.trello.com/1';
export const EVERHOUR_BASE = 'https://api.everhour.com';

const fail = (message, status = 502, retry = false) => Object.assign(new Error(message), { status, retry });

/** A card short link (8 letters and digits) or full card id (24 hex digits); anything else is refused. */
export function checkCardRef(ref) {
  const r = String(ref ?? '').trim();
  if (/^[A-Za-z0-9]{8}$/.test(r) || /^[0-9a-f]{24}$/i.test(r)) return r;
  throw fail('That is not a Trello card link.', 400);
}

async function readError(res) {
  try {
    const text = await res.text();
    try { const j = JSON.parse(text); return String(j.message || j.error || text).slice(0, 200); } catch { return text.slice(0, 200); }
  } catch { return ''; }
}

/**
 * The card's id, short link, name, description and address.
 * @param {{key: string, token: string}} login
 */
export async function fetchCard(login, ref, fetchImpl) {
  const card = checkCardRef(ref);
  if (!login.key || !login.token) throw fail('TRELLO_KEY and TRELLO_TOKEN are not set on the server (see README "Trello").', 500);
  const url = `${TRELLO_BASE}/cards/${encodeURIComponent(card)}?fields=id,shortLink,name,desc,url,closed`;
  let res;
  try {
    // The key and token go in the Authorization header, not the address, so they stay out of logs.
    res = await fetchImpl(url, { headers: { Accept: 'application/json', Authorization: `OAuth oauth_consumer_key="${login.key}", oauth_token="${login.token}"` } });
  } catch (err) {
    throw fail(`Couldn't reach Trello (${err?.message || err}).`, 502, true);
  }
  if (res.status === 401) throw fail('Trello refused the key or token. Check TRELLO_KEY and TRELLO_TOKEN (see README "Trello").', 502);
  if (res.status === 404 || res.status === 400) throw fail("Trello has no such card, or your Trello token can't see its board.", 422);
  if (res.status === 429) throw fail('Trello is busy (too many requests). Try again in a minute.', 503, true);
  if (!res.ok) throw fail(`Trello answered ${res.status}: ${await readError(res)}`, 502, res.status >= 500);
  const j = await res.json();
  if (!j?.id) throw fail('Trello sent a card without an id.', 502);
  return { id: String(j.id), shortLink: String(j.shortLink || card), name: String(j.name ?? ''), desc: String(j.desc ?? ''), url: String(j.url || ''), closed: !!j.closed };
}

async function everhour(login, path, init, fetchImpl) {
  let res;
  try {
    res = await fetchImpl(`${EVERHOUR_BASE}${path}`, {
      ...init,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-Api-Key': login.everhourKey, ...(init?.headers || {}) },
    });
  } catch (err) {
    throw fail(`Couldn't reach Everhour (${err?.message || err}).`, 502, true);
  }
  if (res.status === 401) throw fail('Everhour refused the API key. Check EVERHOUR_API_KEY (see README "Trello").', 502);
  if (res.status === 429) throw fail('Everhour is busy (too many requests). Try again in a minute.', 503, true);
  return res;
}

/**
 * Sets your Everhour time on the card's task for `day` to `seconds`: the day's earlier upload, if any, is replaced.
 * @param {{key: string, token: string, everhourKey: string}} login
 * @param {{card: string, day: string, seconds: number}} upload
 * @returns {Promise<{ok: true, task: string, name: string, day: string, seconds: number}>}
 */
export async function uploadDayTime(login, upload, fetchImpl) {
  if (!login.everhourKey) throw fail('EVERHOUR_API_KEY is not set on the server (see README "Trello").', 500);
  const day = String(upload.day || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw fail('The day must be YYYY-MM-DD.', 400);
  const seconds = Math.round(Number(upload.seconds));
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400) throw fail('The time must be between 0 and 24 hours.', 400);

  const card = await fetchCard(login, upload.card, fetchImpl);
  // Everhour names Trello tasks "tr:" + Trello's card id. Try the short link too, just in case.
  let task = null;
  for (const id of [`tr:${card.id}`, `tr:${card.shortLink}`]) {
    const res = await everhour(login, `/tasks/${encodeURIComponent(id)}`, { method: 'GET' }, fetchImpl);
    if (res.ok) { const j = await res.json(); task = { id: String(j?.id || id), name: String(j?.name || card.name) }; break; }
    if (res.status !== 404 && res.status !== 400) throw fail(`Everhour answered ${res.status} for the card's task: ${await readError(res)}`, 502, res.status >= 500);
  }
  if (!task) {
    throw fail(`Everhour doesn't know the card "${card.name}" yet. Open it once in Trello with the Everhour Power-Up, and check its board is connected to Everhour.`, 422);
  }
  const res = await everhour(login, '/time', { method: 'POST', body: JSON.stringify({ task: task.id, date: day, time: seconds }) }, fetchImpl);
  if (!res.ok) throw fail(`Everhour didn't save the time (${res.status}): ${await readError(res)}`, 502, res.status >= 500);
  return { ok: true, task: task.id, name: task.name, day, seconds };
}
