// Passes DayTask's Granola sign-in requests on to Granola's sign-in server, for phones and browsers.
//
// Why: Granola's sign-in server (mcp-auth.granola.ai) answers a browser's "may I?" check, but its
// real replies leave out the header that lets a web page read them, so a page can't sign in on its
// own. Its notes server (mcp.granola.ai) does allow pages, so only these four calls come through here.
// Nothing is stored or logged: each request goes to Granola and Granola's reply comes back.
//
// Plain JavaScript with fetch passed in, so it's unit-tested (tests/granola-mcp.test.js).

const AUTH = 'https://mcp-auth.granola.ai/oauth2/';
/** The only Granola paths passed on, and how each one's body is sent. */
const PATHS = { register: 'json', device_authorization: 'form', token: 'form', revoke: 'form' };

export class RelayError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/**
 * Send one sign-in request to Granola. `payload` is the request's fields.
 * Returns Granola's reply as { status, body }, error replies included (the page reads OAuth
 * errors such as authorization_pending from them).
 */
export async function relayGranolaAuth(path, payload, fetchImpl = fetch) {
  const kind = Object.hasOwn(PATHS, path) ? PATHS[path] : null;
  if (!kind) throw new RelayError(400, 'Not a Granola sign-in request.');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new RelayError(400, 'The request needs its fields.');
  let init;
  if (kind === 'json') {
    init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) };
  } else {
    const form = {};
    for (const [k, v] of Object.entries(payload)) {
      if (typeof v !== 'string') throw new RelayError(400, `Field ${k} must be text.`);
      form[k] = v;
    }
    init = { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() };
  }
  let res;
  try {
    res = await fetchImpl(AUTH + path, { ...init, signal: AbortSignal.timeout(25_000) });
  } catch (err) {
    throw new RelayError(502, `Couldn't reach Granola from the server (${err?.message || err}).`);
  }
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { error: 'unexpected_reply', error_description: `Granola answered ${res.status}` }; }
  return { status: res.status, body };
}
