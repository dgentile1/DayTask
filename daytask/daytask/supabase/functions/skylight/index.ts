// Supabase Edge Function: pulls your unfinished Skylight chores (and named lists) for DayTask,
// checks chores off (or back on) in Skylight when you check their tasks in DayTask, and sends
// names and notes edited in DayTask.
//
// Why a server function: browsers block web pages from calling Skylight's servers directly,
// and this keeps your Skylight password out of the app. It's stored as a Supabase secret.
//
// Secrets (set once, see README "Skylight"):
//   SKYLIGHT_EMAIL, SKYLIGHT_PASSWORD  your Skylight login
//   SKYLIGHT_ALLOWED_EMAILS            DayTask sign-in emails allowed to use this (comma separated)
//   SKYLIGHT_FRAME                     optional: which Skylight calendar, if you have more than one
//   SKYLIGHT_TOKEN                     optional: a Skylight access token to use instead of signing in
//   SKYLIGHT_API_VERSION               optional: overrides the Skylight-Api-Version header
//
// Pull:  { people: string[], lists: string[], today: "YYYY-MM-DD", check?: string[] }
//        -> { items, done, open, notes, titles, people, lists, warnings }
//           (done / open: the `check` refs checked off / not checked off in Skylight; notes / titles: { ref: note or name })
// Push:  { action: "push", changes: [{ ref, done } or { ref, edit: { title?, description? } }], today }
//        -> { results: [{ ref, ok, error?, retry? }] }
// Either can answer { error } instead.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { fetchSkylightItems, pushSkylightChanges } from './skylight.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });

  // The public anon key alone isn't enough: the caller must be signed in to DayTask
  // with an email on the allow list.
  const allowed = (Deno.env.get('SKYLIGHT_ALLOWED_EMAILS') || '')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length) return reply(500, { error: 'SKYLIGHT_ALLOWED_EMAILS is not set on the server (see README).' });
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') || '' } },
  });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return reply(401, { error: 'Sign in to DayTask first.' });
  if (!allowed.includes((user.email || '').toLowerCase())) return reply(403, { error: 'This DayTask account may not use the Skylight import.' });

  let body: { action?: string; people?: string[]; lists?: string[]; today?: string; check?: string[]; changes?: { ref: string; done?: boolean; edit?: { title?: string; description?: string } }[] };
  try { body = await req.json(); } catch { return reply(400, { error: 'Request body must be JSON.' }); }

  const login = {
    email: Deno.env.get('SKYLIGHT_EMAIL') || '',
    password: Deno.env.get('SKYLIGHT_PASSWORD') || '',
    frame: Deno.env.get('SKYLIGHT_FRAME') || undefined,
    token: Deno.env.get('SKYLIGHT_TOKEN') || undefined,
    apiVersion: Deno.env.get('SKYLIGHT_API_VERSION') || undefined,
    today: String(body.today || ''),
  };
  try {
    if (body.action === 'push') {
      const changes = (Array.isArray(body.changes) ? body.changes : [])
        .map((c) => (c?.edit && typeof c.edit === 'object'
          ? { ref: String(c.ref || ''), edit: {
              ...(typeof c.edit.title === 'string' ? { title: c.edit.title } : {}),
              ...(typeof c.edit.description === 'string' ? { description: c.edit.description } : {}),
            } }
          : { ref: String(c?.ref || ''), done: !!c?.done }));
      return reply(200, await pushSkylightChanges(login, changes, fetch));
    }
    const result = await fetchSkylightItems({
      ...login,
      people: Array.isArray(body.people) ? body.people : [],
      lists: Array.isArray(body.lists) ? body.lists : [],
      check: Array.isArray(body.check) ? body.check : [],
    }, fetch);
    return reply(200, result);
  } catch (err) {
    const status = typeof (err as { status?: number }).status === 'number' ? (err as { status: number }).status : 500;
    return reply(status, { error: (err as Error).message || 'Skylight request failed.' });
  }
});
