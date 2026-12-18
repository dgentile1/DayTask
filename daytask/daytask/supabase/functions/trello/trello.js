// Trello calls for the `trello` Edge Function (index.ts): reading a card, and the active cards on a
// board (for splitting time), with Trello's REST API,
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

/** A GET to Trello's API with the key and token in the Authorization header (not the address, so they stay out of logs). */
async function trelloGet(login, path, fetchImpl, notFound) {
  if (!login.key || !login.token) throw fail('TRELLO_KEY and TRELLO_TOKEN are not set on the server (see README "Trello").', 500);
  let res;
  try {
    res = await fetchImpl(`${TRELLO_BASE}${path}`, { headers: { Accept: 'application/json', Authorization: `OAuth oauth_consumer_key="${login.key}", oauth_token="${login.token}"` } });
  } catch (err) {
    throw fail(`Couldn't reach Trello (${err?.message || err}).`, 502, true);
  }
  if (res.status === 401) throw fail('Trello refused the key or token. Check TRELLO_KEY and TRELLO_TOKEN (see README "Trello").', 502);
  if (res.status === 404 || res.status === 400) throw fail(notFound, 422);
  if (res.status === 429) throw fail('Trello is busy (too many requests). Try again in a minute.', 503, true);
  if (!res.ok) throw fail(`Trello answered ${res.status}: ${await readError(res)}`, 502, res.status >= 500);
  return res.json();
}

/** A board or list name for matching: case, spacing, "&"/"and" and a trailing " board" don't matter. */
export const sameName = (s) => String(s ?? '').toLowerCase().replace(/&/g, ' and ').replace(/\s+/g, ' ').trim().replace(/ board$/, '');

/** What the app may ask for: a board name and up to 20 list names, each up to 100 characters. */
export function checkActiveRequest(board, lists) {
  const b = String(board ?? '').trim();
  if (!b || b.length > 100) throw fail('Give the board name.', 400);
  if (!Array.isArray(lists) || !lists.length || lists.length > 20) throw fail('Give 1 to 20 list names.', 400);
  const l = lists.map((x) => String(x ?? '').trim());
  if (l.some((x) => !x || x.length > 100)) throw fail('List names must be 1 to 100 characters.', 400);
  return { board: b, lists: l };
}

/**
 * The open cards in the named lists of your open board called `board` (the boards the token's
 * account can see): { board, cards: [{ shortLink, name, list }], missingLists: [names not found] }.
 * @param {{key: string, token: string}} login
 */
export async function fetchActiveCards(login, board, lists, fetchImpl) {
  const want = checkActiveRequest(board, lists);
  const boards = await trelloGet(login, '/members/me/boards?filter=open&fields=name,shortLink', fetchImpl, "Trello couldn't list your boards.");
  const found = (Array.isArray(boards) ? boards : []).filter((b) => sameName(b.name) === sameName(want.board));
  if (!found.length) {
    const names = (Array.isArray(boards) ? boards : []).map((b) => b.name).slice(0, 15).join(', ');
    throw fail(`No open Trello board called "${want.board}"${names ? ` (your boards: ${names})` : ''}.`, 422);
  }
  const wanted = new Map(want.lists.map((n) => [sameName(n), n]));
  const seen = new Set();
  const cards = [];
  for (const b of found) {
    const id = encodeURIComponent(String(b.shortLink || b.id));
    const ls = await trelloGet(login, `/boards/${id}/lists?filter=open&fields=name&cards=open&card_fields=name,shortLink`, fetchImpl, `Trello couldn't read the lists on "${b.name}".`);
    for (const l of Array.isArray(ls) ? ls : []) {
      const key = sameName(l.name);
      if (!wanted.has(key)) continue;
      seen.add(key);
      for (const c of Array.isArray(l.cards) ? l.cards : []) {
        if (c?.shortLink && !c.closed) cards.push({ shortLink: String(c.shortLink), name: String(c.name ?? ''), list: String(l.name) });
      }
    }
  }
  return { board: String(found[0].name), cards, missingLists: [...wanted].filter(([k]) => !seen.has(k)).map(([, n]) => n) };
}

/**
 * The card's id, short link, name, description and address.
 * @param {{key: string, token: string}} login
 */
export async function fetchCard(login, ref, fetchImpl) {
  const card = checkCardRef(ref);
  const j = await trelloGet(login, `/cards/${encodeURIComponent(card)}?fields=id,shortLink,name,desc,url,closed`, fetchImpl, "Trello has no such card, or your Trello token can't see its board.");
  if (!j?.id) throw fail('Trello sent a card without an id.', 502);
  return { id: String(j.id), shortLink: String(j.shortLink || card), name: String(j.name ?? ''), desc: String(j.desc ?? ''), url: String(j.url || ''), closed: !!j.closed };
}
