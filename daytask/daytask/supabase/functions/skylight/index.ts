// Supabase Edge Function: pulls your unfinished Skylight chores (and named lists) for DayTask.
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
// Request body: { people: string[], lists: string[], today: "YYYY-MM-DD" }
// Response:     { items, people, lists, warnings }  or  { error }
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { fetchSkylightItems } from './skylight.js';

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

  let body: { people?: string[]; lists?: string[]; today?: string };
  try { body = await req.json(); } catch { return reply(400, { error: 'Request body must be JSON.' }); }

  try {
    const result = await fetchSkylightItems({
      email: Deno.env.get('SKYLIGHT_EMAIL') || '',
      password: Deno.env.get('SKYLIGHT_PASSWORD') || '',
      frame: Deno.env.get('SKYLIGHT_FRAME') || undefined,
      token: Deno.env.get('SKYLIGHT_TOKEN') || undefined,
      apiVersion: Deno.env.get('SKYLIGHT_API_VERSION') || undefined,
      people: Array.isArray(body.people) ? body.people : [],
      lists: Array.isArray(body.lists) ? body.lists : [],
      today: String(body.today || ''),
    }, fetch);
    return reply(200, result);
  } catch (err) {
    const status = typeof (err as { status?: number }).status === 'number' ? (err as { status: number }).status : 500;
    return reply(status, { error: (err as Error).message || 'Skylight import failed.' });
  }
});
