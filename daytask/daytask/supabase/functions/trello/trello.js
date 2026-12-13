// Trello calls for the `trello` Edge Function (index.ts): reading a card with Trello's REST API,
// using your API key and token. API docs: https://developer.atlassian.com/cloud/trello/rest/
//
// Plain JavaScript (no Deno or Node APIs), with fetch injected, so tests/trello.test.js can run it
// against a fake Trello.

export const TRELLO_BASE = 'https://api.trello.com/1';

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
