// Granola through its official MCP server, straight from the page: how phones and browsers get
// meeting notes without the desktop app. The same steps as desktop/GranolaSync.cs: a device-code
// sign-in (approve once in Granola's page), then search_meetings for what changed and get_meetings
// to read it, oldest change first, so a sync cut short (Granola's hourly limit) resumes after the
// last note it saved.
//
// Granola's notes server (mcp.granola.ai) lets web pages read its replies; its sign-in server
// (mcp-auth.granola.ai) doesn't. So the sign-in calls go through an `auth` function: in the app,
// the granola-auth Edge Function (supabase/functions/granola-auth), which passes them on to
// Granola; directAuth(fetch) talks to Granola itself and is what the tests use.
//
// The sign-in (a refresh token) is kept in this browser's storage for the DayTask account that
// made it, and nowhere else.

const AUTH = 'https://mcp-auth.granola.ai/oauth2/';
export const MCP_URL = 'https://mcp.granola.ai/mcp';
const SCOPE = 'openid offline_access';
const PROTOCOL = '2025-06-18';
/** get_meetings reads at most 10 meetings a call; Granola's free plan allows 10 calls an hour. */
export const READ_BATCH = 10;

/** kind: 'error' (show it), 'limited' (hourly limit: what was read is kept), 'signedOut' (connect again). */
export class GranolaError extends Error {
  constructor(message, kind = 'error') { super(message); this.name = 'GranolaError'; this.kind = kind; }
}
const limitedError = () => new GranolaError("Granola's hourly limit was reached", 'limited');
const signedOutError = (why = 'the Granola sign-in has expired or was revoked') => new GranolaError(`${why}. Connect Granola again`, 'signedOut');

const unescapeXml = (s) => String(s ?? '')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? unescapeXml(m[1]) : null;
};

/** fetch with a time limit, turning network failures into a GranolaError. */
async function request(fetchImpl, url, init, { timeoutMs = 30_000, signal } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort);
  try {
    return await fetchImpl(url, { ...init, signal: ac.signal });
  } catch (err) {
    if (signal?.aborted) throw err;
    if (ac.signal.aborted) throw new GranolaError("Granola didn't answer in time");
    throw new GranolaError(`couldn't reach Granola (${err?.message || err})`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

async function readJson(res) {
  try { return JSON.parse(await res.text()) ?? {}; } catch { throw new GranolaError("Granola's sign-in sent an unexpected reply"); }
}

/**
 * Talk to Granola's sign-in server straight from here. An `auth` function: (path, payload, { signal })
 * resolves to Granola's reply { status, body }. register's payload goes as JSON, the others as a form.
 * (Browsers can't read these replies, so the app uses the granola-auth Edge Function instead.)
 */
export function directAuth(fetchImpl = fetch) {
  return async (path, payload, opts) => {
    const json = path === 'register';
    const res = await request(fetchImpl, AUTH + path, {
      method: 'POST',
      headers: { 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded' },
      body: json ? JSON.stringify(payload) : new URLSearchParams(payload).toString(),
    }, opts);
    return { status: res.status, body: await readJson(res) };
  };
}

// ---------------------------------------------------------------- sign-in

/** Register DayTask with Granola's sign-in server (once per device). Returns the client id, which isn't a secret. */
export async function registerClient(auth) {
  const { status, body: r } = await auth('register', {
    client_name: 'DayTask web',
    grant_types: ['urn:ietf:params:oauth:grant-type:device_code', 'refresh_token', 'authorization_code'],
    response_types: ['code'],
    // Required by Granola's registration; DayTask signs in with a device code and never uses it.
    redirect_uris: ['http://127.0.0.1:53682/callback'],
    token_endpoint_auth_method: 'none',
    scope: SCOPE,
  });
  if (typeof r?.client_id !== 'string' || !r.client_id) {
    throw new GranolaError(`Granola wouldn't register DayTask (${r?.error_description || r?.error || status})`);
  }
  return r.client_id;
}

/** Start a device sign-in: the code to show and the page where it's approved. */
export async function startDeviceSignIn(clientId, auth) {
  const { body: r } = await auth('device_authorization', { client_id: clientId, scope: SCOPE, resource: MCP_URL });
  if (typeof r.device_code !== 'string') throw new GranolaError(`Granola didn't start the sign-in (${r.error_description || r.error || 'no code'})`);
  const verificationUri = r.verification_uri || 'https://mcp-auth.granola.ai/device';
  return {
    deviceCode: r.device_code,
    userCode: r.user_code || '',
    verificationUri,
    verificationUriComplete: r.verification_uri_complete || verificationUri,
    interval: Number(r.interval) || 5,
    expiresIn: Number(r.expires_in) || 300,
  };
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return; }
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason ?? new Error('aborted')); }, { once: true });
});

/** Wait for the person to approve the code in Granola's page. Returns { accessToken, refreshToken }. */
export async function waitForApproval(clientId, code, { auth, signal, sleep = wait, now = Date.now }) {
  let interval = Math.max(1, code.interval) * 1000;
  const deadline = now() + code.expiresIn * 1000;
  while (now() < deadline) {
    await sleep(interval, signal);
    const { body: r } = await auth('token', {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: code.deviceCode, client_id: clientId,
    }, { signal });
    if (signal?.aborted) throw signal.reason ?? new Error('aborted');
    if (typeof r.access_token === 'string') return { accessToken: r.access_token, refreshToken: r.refresh_token || null };
    switch (r.error) {
      case 'authorization_pending': continue;
      case 'slow_down': interval += 5000; continue;
      case 'access_denied': throw new GranolaError('the sign-in was declined in Granola');
      case 'expired_token': throw new GranolaError('the code expired before it was approved');
      default: throw new GranolaError(`Granola's sign-in failed (${r.error_description || r.error || 'no reply'})`);
    }
  }
  throw new GranolaError('the code expired before it was approved');
}

/** A fresh access token from the saved sign-in. Granola may hand back a new refresh token too. */
export async function refreshSignIn(login, auth) {
  const { body: r } = await auth('token', {
    grant_type: 'refresh_token', refresh_token: login.refreshToken, client_id: login.clientId, resource: MCP_URL,
  });
  if (typeof r.access_token === 'string') return { accessToken: r.access_token, refreshToken: r.refresh_token || null };
  if (['invalid_grant', 'invalid_client', 'unauthorized_client'].includes(r.error)) throw signedOutError();
  throw new GranolaError(`Granola's sign-in failed (${r.error_description || r.error || 'no reply'})`);
}

/** Best effort: tell Granola to forget this sign-in. */
export async function revokeSignIn(login, auth) {
  try {
    await auth('revoke', { token: login.refreshToken, token_type_hint: 'refresh_token', client_id: login.clientId });
  } catch { /* removed here either way */ }
}

// ---------------------------------------------------------------- MCP

/** The JSON-RPC reply with this id, from a JSON body or server-sent events. Pure. */
export function rpcResult(text, contentType, id) {
  const messages = /text\/event-stream/i.test(contentType || '')
    ? String(text).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).filter(Boolean)
    : [String(text)];
  for (const m of messages.reverse()) {
    let node;
    try { node = JSON.parse(m); } catch { continue; }
    if (node?.id !== id) continue;
    if (node.error) throw new GranolaError(`Granola: ${node.error.message || 'error'}`);
    return node.result;
  }
  throw new GranolaError('Granola sent no reply');
}

/** A tool result's text; tool errors become GranolaErrors (rate limits their own kind). Pure. */
export function toolText(result) {
  const text = (result?.content || []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n');
  if (result?.isError) {
    if (/rate[\s_-]?limit/i.test(text)) throw limitedError();
    throw new GranolaError(`Granola: ${text.length > 200 ? `${text.slice(0, 200)}…` : text}`);
  }
  return text;
}

/** A minimal MCP client (Streamable HTTP) for calling Granola's tools. */
export class GranolaMcp {
  constructor(accessToken, { fetchImpl = fetch, version = '' } = {}) {
    this.token = accessToken; this.fetch = fetchImpl; this.version = version; this.session = null; this.nextId = 0;
  }

  async send(method, params, notification = false) {
    const id = ++this.nextId;
    const body = { jsonrpc: '2.0', method, ...(params ? { params } : {}), ...(notification ? {} : { id }) };
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${this.token}` };
    if (this.session) headers['Mcp-Session-Id'] = this.session;
    if (id > 1) headers['MCP-Protocol-Version'] = PROTOCOL;
    const res = await request(this.fetch, MCP_URL, { method: 'POST', headers, body: JSON.stringify(body) }, { timeoutMs: 90_000 });
    this.session = res.headers.get('Mcp-Session-Id') || this.session;
    if (res.status === 401) throw signedOutError("Granola didn't accept the sign-in");
    if (res.status === 429) throw limitedError();
    const text = await res.text();
    if (!res.ok) throw new GranolaError(`Granola answered ${res.status}`);
    if (notification) return null;
    return rpcResult(text, res.headers.get('Content-Type'), id);
  }

  async initialize() {
    await this.send('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'DayTask', version: this.version } });
    await this.send('notifications/initialized', null, true);
  }

  async callTool(name, args) {
    return toolText(await this.send('tools/call', { name, arguments: args }));
  }
}

// ---------------------------------------------------------------- sync

/** One page of search_meetings: changed meetings ({ id, updated }) and the cursor for the next page. Pure. */
export function parseChangedMeetings(text) {
  const t = String(text ?? '').replace(/<upcoming_meetings[\s\S]*?<\/upcoming_meetings>/gi, '');
  const changed = [];
  for (const [tag] of t.matchAll(/<meeting\s[^>]*>/gi)) {
    const id = attr(tag, 'id');
    if (!id || !/^not_/i.test(id)) continue;
    changed.push({ id, updated: Date.parse(attr(tag, 'updated_at') || attr(tag, 'created_at') || '') || 0 });
  }
  const page = t.match(/<pagination\s[^>]*>/i)?.[0];
  const nextCursor = page && attr(page, 'has_more') === 'true' ? attr(page, 'next_cursor') || null : null;
  return { changed, nextCursor };
}

/** get_meetings' <meeting> blocks by id. Pure. */
export function meetingBlocks(text) {
  const blocks = new Map();
  for (const [block] of String(text ?? '').matchAll(/<meeting\s[^>]*>[\s\S]*?<\/meeting>/gi)) {
    const id = attr(block.match(/<meeting\s[^>]*>/i)[0], 'id');
    if (id) blocks.set(id, block);
  }
  return blocks;
}

/**
 * Find meetings changed after `since` (ISO time, or null for all the plan allows), then read them,
 * oldest change first, handing each batch of <meeting> blocks to onBatch(text, done, total).
 * Granola's hourly limit ends it early with { limited: true }, after handing over every change up to
 * the first one not read, so the next sync carries on from there. Same as GranolaSync.RunAsync.
 */
export async function runGranolaSync(callTool, since, onBatch) {
  const changed = new Map();
  let cursor = null;
  do {
    const args = cursor ? { cursor } : { updated_after: since || '2000-01-01T00:00:00Z', limit: 100, max_participants: 0 };
    const page = parseChangedMeetings(await callTool('search_meetings', args));
    for (const c of page.changed) changed.set(c.id, c.updated);
    cursor = page.nextCursor;
  } while (cursor);

  const ordered = [...changed].sort((a, b) => a[1] - b[1]).map(([id]) => id);
  if (!ordered.length) { await onBatch('', 0, 0); return { fetched: 0, total: 0, limited: false }; }

  let done = 0;
  for (let i = 0; i < ordered.length; i += READ_BATCH) {
    const chunk = ordered.slice(i, i + READ_BATCH);
    const blocks = new Map();
    let wanted = chunk;
    try {
      // Meetings that don't fit in one reply are listed as omitted: ask again for the rest.
      while (wanted.length) {
        const before = blocks.size;
        for (const [id, b] of meetingBlocks(await callTool('get_meetings', { meeting_ids: wanted, attachments: 'none' }))) blocks.set(id, b);
        if (blocks.size === before) break; // nothing more comes back for the rest: inaccessible or gone
        wanted = wanted.filter((id) => !blocks.has(id));
      }
    } catch (err) {
      if (err?.kind !== 'limited') throw err;
      const kept = [];
      for (const id of chunk) { if (!blocks.has(id)) break; kept.push(id); }
      done += kept.length;
      await onBatch(kept.map((id) => blocks.get(id)).join('\n'), done, ordered.length);
      return { fetched: done, total: ordered.length, limited: true };
    }
    done += chunk.length;
    await onBatch(chunk.filter((id) => blocks.has(id)).map((id) => blocks.get(id)).join('\n'), done, ordered.length);
  }
  return { fetched: done, total: ordered.length, limited: false };
}

// ---------------------------------------------------------------- where the sign-in is kept

/**
 * The Granola sign-in for one DayTask account in this browser: { clientId, refreshToken, email, plan }.
 * Kept per account, so signing in to DayTask as someone else on the same device doesn't reach it.
 */
export function granolaLoginStore(userId, storage = globalThis.localStorage) {
  const key = `daytask.granola.login.${userId}`;
  const clientKey = 'daytask.granola.client';
  const get = (k) => { try { return storage?.getItem(k) ?? null; } catch { return null; } };
  const set = (k, v) => { try { if (v == null) storage?.removeItem(k); else storage?.setItem(k, v); } catch { /* storage blocked */ } };
  return {
    load() {
      try {
        const l = JSON.parse(get(key) || 'null');
        return l && typeof l.refreshToken === 'string' && l.refreshToken && typeof l.clientId === 'string' && l.clientId ? l : null;
      } catch { return null; }
    },
    save(login) { set(key, JSON.stringify(login)); },
    remove() { set(key, null); },
    /** DayTask's registration on this device. Not a secret: it names the app, not you. */
    clientId() { return get(clientKey); },
    saveClientId(id) { set(clientKey, id); },
  };
}

/** Run fn with only one tab of DayTask at a time (a refresh token works once when Granola rotates it). */
export function withGranolaLock(fn) {
  const locks = globalThis.navigator?.locks;
  return locks?.request ? locks.request('daytask-granola', fn) : fn();
}
