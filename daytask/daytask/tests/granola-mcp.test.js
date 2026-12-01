import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  GranolaError, GranolaMcp, directAuth, registerClient, startDeviceSignIn, waitForApproval, refreshSignIn,
  rpcResult, toolText, parseChangedMeetings, meetingBlocks, runGranolaSync, granolaLoginStore, READ_BATCH,
} from '../web/js/integrations/granola/mcp.js';
import { relayGranolaAuth, RelayError } from '../supabase/functions/granola-auth/relay.js';

// A stand-in for fetch: answers each request with the next reply from `replies`, recording what was asked.
function fakeFetch(replies) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, init, body: init.body });
    const r = typeof replies === 'function' ? replies(url, init, calls.length) : replies.shift();
    if (r instanceof Error) throw r;
    const { status = 200, body = {}, headers = {} } = r;
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return {
      status, ok: status >= 200 && status < 300,
      headers: { get: (k) => Object.entries(headers).find(([h]) => h.toLowerCase() === k.toLowerCase())?.[1] ?? null },
      text: async () => text,
    };
  };
  fn.calls = calls;
  return fn;
}

const meetingTag = (id, updated) => `<meeting id="${id}" title="T ${id}" meeting_at="2026-11-01T10:00:00Z" updated_at="${updated}">`;
const block = (id, updated = '2026-11-01T11:00:00Z') => `${meetingTag(id, updated)}<summary>Notes for ${id}</summary></meeting>`;

test('registers DayTask as a public device-code client', async () => {
  const f = fakeFetch([{ status: 201, body: { client_id: 'client_1' } }]);
  assert.equal(await registerClient(directAuth(f)), 'client_1');
  const sent = JSON.parse(f.calls[0].body);
  assert.equal(f.calls[0].url, 'https://mcp-auth.granola.ai/oauth2/register');
  assert.ok(sent.grant_types.includes('urn:ietf:params:oauth:grant-type:device_code'));
  assert.equal(sent.token_endpoint_auth_method, 'none');

  const bad = fakeFetch([{ status: 400, body: { error: 'invalid_client_metadata' } }]);
  await assert.rejects(registerClient(directAuth(bad)), /wouldn't register DayTask \(invalid_client_metadata\)/);
  await assert.rejects(registerClient(directAuth(fakeFetch([new TypeError('Failed to fetch')]))), /couldn't reach Granola/);
});

test('device sign-in: code, then waits through pending and slow_down until approved', async () => {
  const f = fakeFetch([
    { body: { device_code: 'dev', user_code: 'ABCD-EFGH', verification_uri: 'https://mcp-auth.granola.ai/device', verification_uri_complete: 'https://mcp-auth.granola.ai/device?user_code=ABCD-EFGH', interval: 5, expires_in: 300 } },
    { status: 400, body: { error: 'authorization_pending' } },
    { status: 400, body: { error: 'slow_down' } },
    { body: { access_token: 'at', refresh_token: 'rt' } },
  ]);
  const code = await startDeviceSignIn('client_1', directAuth(f));
  assert.equal(code.userCode, 'ABCD-EFGH');
  assert.match(new URLSearchParams(f.calls[0].body).get('resource'), /mcp\.granola\.ai\/mcp/);
  const waits = [];
  const tokens = await waitForApproval('client_1', code, { auth: directAuth(f), sleep: async (ms) => { waits.push(ms); }, now: () => 0 });
  assert.deepEqual(tokens, { accessToken: 'at', refreshToken: 'rt' });
  assert.deepEqual(waits, [5000, 5000, 10000]); // slow_down adds 5 seconds
  assert.equal(new URLSearchParams(f.calls[1].body).get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
});

test('device sign-in: declined and expired codes say so', async () => {
  const code = { deviceCode: 'd', interval: 1, expiresIn: 60 };
  const opts = (f) => ({ auth: directAuth(f), sleep: async () => {}, now: () => 0 });
  await assert.rejects(waitForApproval('c', code, opts(fakeFetch([{ status: 400, body: { error: 'access_denied' } }]))), /declined/);
  await assert.rejects(waitForApproval('c', code, opts(fakeFetch([{ status: 400, body: { error: 'expired_token' } }]))), /expired/);
  let t = 0;
  const pending = fakeFetch(() => ({ status: 400, body: { error: 'authorization_pending' } }));
  await assert.rejects(waitForApproval('c', code, { auth: directAuth(pending), sleep: async () => { t += 30_000; }, now: () => t }), /expired/);
});

test('refresh: a revoked sign-in means connect again; anything else is an error to show', async () => {
  const login = { clientId: 'c', refreshToken: 'rt' };
  assert.deepEqual(await refreshSignIn(login, directAuth(fakeFetch([{ body: { access_token: 'a2', refresh_token: 'rt2' } }]))), { accessToken: 'a2', refreshToken: 'rt2' });
  await assert.rejects(refreshSignIn(login, directAuth(fakeFetch([{ status: 400, body: { error: 'invalid_grant' } }]))),
    (e) => e instanceof GranolaError && e.kind === 'signedOut' && /Connect Granola again/.test(e.message));
  await assert.rejects(refreshSignIn(login, directAuth(fakeFetch([{ status: 500, body: { error: 'server_error' } }]))),
    (e) => e.kind === 'error');
});

test('MCP replies come as JSON or as server-sent events', () => {
  assert.deepEqual(rpcResult('{"jsonrpc":"2.0","id":2,"result":{"ok":1}}', 'application/json', 2), { ok: 1 });
  const sse = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nevent: message\ndata: {"jsonrpc":"2.0","id":3,"result":{"content":[]}}\n\n';
  assert.deepEqual(rpcResult(sse, 'text/event-stream', 3), { content: [] });
  assert.throws(() => rpcResult('{"jsonrpc":"2.0","id":4,"error":{"message":"nope"}}', 'application/json', 4), /Granola: nope/);
  assert.throws(() => rpcResult('', 'text/event-stream', 5), /no reply/);
});

test('tool errors: rate limits are their own kind', () => {
  assert.equal(toolText({ content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }), 'a\nb');
  assert.throws(() => toolText({ isError: true, content: [{ type: 'text', text: 'Rate limit exceeded. Try later.' }] }), (e) => e.kind === 'limited');
  assert.throws(() => toolText({ isError: true, content: [{ type: 'text', text: 'Meeting not found' }] }), (e) => e.kind === 'error');
});

test('MCP client keeps the session id, sends the bearer token and maps 401/429', async () => {
  const f = fakeFetch([
    { headers: { 'Mcp-Session-Id': 's1', 'Content-Type': 'application/json' }, body: { jsonrpc: '2.0', id: 1, result: {} } },
    { status: 202, body: '' },
    { headers: { 'Content-Type': 'text/event-stream' }, body: 'data: {"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"hello"}]}}\n\n' },
    { status: 429, body: '' },
  ]);
  const mcp = new GranolaMcp('at', { fetchImpl: f, version: '9.9.9' });
  await mcp.initialize();
  assert.equal(await mcp.callTool('get_account_info', {}), 'hello');
  assert.equal(f.calls[0].init.headers.Authorization, 'Bearer at');
  assert.equal(f.calls[0].init.headers['Mcp-Session-Id'], undefined);
  assert.equal(f.calls[2].init.headers['Mcp-Session-Id'], 's1');
  assert.equal(f.calls[2].init.headers['MCP-Protocol-Version'], '2025-06-18');
  await assert.rejects(mcp.callTool('get_meetings', {}), (e) => e.kind === 'limited');
  const gone = new GranolaMcp('old', { fetchImpl: fakeFetch([{ status: 401, body: '' }]) });
  await assert.rejects(gone.initialize(), (e) => e.kind === 'signedOut');
});

test('search_meetings pages: only note ids, upcoming meetings left out, cursor when there is more', () => {
  const text = `<meetings>${meetingTag('not_a', '2026-11-02T00:00:00Z')}</meeting>${meetingTag('evt_x', '2026-11-02T00:00:00Z')}</meeting>
    <upcoming_meetings>${meetingTag('not_future', '2026-11-03T00:00:00Z')}</meeting></upcoming_meetings>
    <pagination has_more="true" next_cursor="c&amp;2"/></meetings>`;
  const page = parseChangedMeetings(text);
  assert.deepEqual(page.changed.map((c) => c.id), ['not_a']);
  assert.equal(page.nextCursor, 'c&2');
  assert.equal(parseChangedMeetings('<pagination has_more="false" next_cursor="x"/>').nextCursor, null);
  assert.deepEqual([...meetingBlocks(`${block('not_a')}\n${block('not_b')}`).keys()], ['not_a', 'not_b']);
});

test('sync reads changes oldest first, in batches, asking again for omitted meetings', async () => {
  const ids = Array.from({ length: 12 }, (_, i) => `not_${String(i).padStart(2, '0')}`);
  // Newest first from search, across two pages.
  const tags = ids.map((id, i) => `${meetingTag(id, `2026-11-${String(i + 1).padStart(2, '0')}T00:00:00Z`)}</meeting>`).reverse();
  const calls = [];
  const callTool = async (name, args) => {
    calls.push([name, args]);
    if (name === 'search_meetings') {
      return args.cursor ? tags.slice(6).join('') : `${tags.slice(0, 6).join('')}<pagination has_more="true" next_cursor="p2"/>`;
    }
    // The first read of each batch leaves the last meeting out, as Granola does when a reply is full.
    const wanted = args.meeting_ids;
    const give = wanted.length > 1 ? wanted.slice(0, -1) : wanted;
    return give.map((id) => block(id)).join('');
  };
  const batches = [];
  const result = await runGranolaSync(callTool, '2026-10-01T00:00:00Z', async (text, done, total) => { batches.push({ ids: [...meetingBlocks(text).keys()], done, total }); });
  assert.deepEqual(result, { fetched: 12, total: 12, limited: false });
  assert.deepEqual(calls[0], ['search_meetings', { updated_after: '2026-10-01T00:00:00Z', limit: 100, max_participants: 0 }]);
  assert.deepEqual(calls[1], ['search_meetings', { cursor: 'p2' }]);
  assert.deepEqual(batches.map((b) => b.ids), [ids.slice(0, READ_BATCH), ids.slice(READ_BATCH)]);
  assert.deepEqual(batches.map((b) => b.done), [10, 12]);
  const reads = calls.filter(([n]) => n === 'get_meetings').map(([, a]) => a.meeting_ids);
  assert.deepEqual(reads[1], [ids[9]]); // the omitted one, asked for again
});

test('sync stopped by the hourly limit keeps every change up to the first unread one', async () => {
  const ids = ['not_1', 'not_2', 'not_3'];
  let reads = 0;
  const callTool = async (name, args) => {
    if (name === 'search_meetings') return ids.map((id, i) => `${meetingTag(id, `2026-11-0${i + 1}T00:00:00Z`)}</meeting>`).join('');
    reads += 1;
    if (reads === 1) return block(args.meeting_ids[0]); // only the first fits
    throw new GranolaError('limit', 'limited');
  };
  const batches = [];
  const result = await runGranolaSync(callTool, null, async (text, done, total) => { batches.push({ ids: [...meetingBlocks(text).keys()], done, total }); });
  assert.deepEqual(result, { fetched: 1, total: 3, limited: true });
  assert.deepEqual(batches, [{ ids: ['not_1'], done: 1, total: 3 }]);
});

test('nothing changed: one empty batch, so the page can finish', async () => {
  const batches = [];
  const result = await runGranolaSync(async () => '<meetings></meetings>', null, async (...a) => { batches.push(a); });
  assert.deepEqual(result, { fetched: 0, total: 0, limited: false });
  assert.deepEqual(batches, [['', 0, 0]]);
});

test('other errors stop the sync', async () => {
  const callTool = async (name) => { if (name === 'search_meetings') return `${meetingTag('not_1', '2026-11-01T00:00:00Z')}</meeting>`; throw new GranolaError('boom'); };
  await assert.rejects(runGranolaSync(callTool, null, async () => {}), /boom/);
});

test('the sign-in is kept per DayTask account in this browser', () => {
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const a = granolaLoginStore('user-a', storage);
  const b = granolaLoginStore('user-b', storage);
  assert.equal(a.load(), null);
  a.save({ clientId: 'c', refreshToken: 'rt', email: 'a@example.com', plan: 'free' });
  assert.equal(a.load().email, 'a@example.com');
  assert.equal(b.load(), null, 'another account on the same device sees nothing');
  a.saveClientId('client_1');
  assert.equal(b.clientId(), 'client_1', 'the app registration is per device, not secret');
  mem.set('daytask.granola.login.user-b', '{not json');
  assert.equal(b.load(), null);
  a.remove();
  assert.equal(a.load(), null);
  const blocked = granolaLoginStore('x', { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() {} });
  assert.equal(blocked.load(), null);
  blocked.save({ clientId: 'c', refreshToken: 'r' }); // doesn't throw
});

test('the page signs in through an auth function, so the relay can stand in for Granola', async () => {
  const sent = [];
  const auth = async (path, payload) => {
    sent.push([path, payload]);
    if (path === 'register') return { status: 201, body: { client_id: 'client_r' } };
    if (path === 'device_authorization') return { status: 200, body: { device_code: 'd', user_code: 'U', interval: 1, expires_in: 60 } };
    return { status: 400, body: { error: 'access_denied' } };
  };
  assert.equal(await registerClient(auth), 'client_r');
  const code = await startDeviceSignIn('client_r', auth);
  await assert.rejects(waitForApproval('client_r', code, { auth, sleep: async () => {}, now: () => 0 }), /declined/);
  assert.deepEqual(sent.map(([p]) => p), ['register', 'device_authorization', 'token']);
  assert.equal(sent[1][1].resource, 'https://mcp.granola.ai/mcp');
});

test('relay: passes the four sign-in calls to Granola and hands back its reply, errors included', async () => {
  const f = fakeFetch([
    { status: 201, body: { client_id: 'client_1' } },
    { status: 400, body: { error: 'authorization_pending' } },
    { status: 502, body: '<html>bad gateway</html>' },
  ]);
  assert.deepEqual(await relayGranolaAuth('register', { client_name: 'DayTask web', scope: 'openid' }, f), { status: 201, body: { client_id: 'client_1' } });
  assert.equal(f.calls[0].url, 'https://mcp-auth.granola.ai/oauth2/register');
  assert.equal(f.calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(f.calls[0].body), { client_name: 'DayTask web', scope: 'openid' });

  assert.deepEqual(await relayGranolaAuth('token', { grant_type: 'x', device_code: 'd' }, f), { status: 400, body: { error: 'authorization_pending' } });
  assert.equal(f.calls[1].url, 'https://mcp-auth.granola.ai/oauth2/token');
  assert.equal(f.calls[1].init.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(new URLSearchParams(f.calls[1].body).get('device_code'), 'd');

  const odd = await relayGranolaAuth('revoke', { token: 't' }, f);
  assert.equal(odd.status, 502);
  assert.equal(odd.body.error, 'unexpected_reply');
});

test('relay: refuses anything that is not one of the sign-in calls', async () => {
  const f = fakeFetch(() => { throw new Error('must not be called'); });
  for (const path of ['', 'userinfo', '../admin', 'https://evil.example/', 'constructor', '__proto__', 'toString']) {
    await assert.rejects(relayGranolaAuth(path, {}, f), (e) => e instanceof RelayError && e.status === 400, path);
  }
  await assert.rejects(relayGranolaAuth('token', null, f), (e) => e.status === 400);
  await assert.rejects(relayGranolaAuth('token', ['x'], f), (e) => e.status === 400);
  await assert.rejects(relayGranolaAuth('token', { grant_type: { nested: 1 } }, f), (e) => e.status === 400);
  assert.equal(f.calls.length, 0);
  await assert.rejects(relayGranolaAuth('token', { a: 'b' }, fakeFetch([new TypeError('down')])), (e) => e.status === 502 && /Couldn't reach Granola/.test(e.message));
});
