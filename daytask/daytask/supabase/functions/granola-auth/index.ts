// Supabase Edge Function: passes DayTask's Granola sign-in requests (phone and browser) on to
// Granola's sign-in server, which doesn't let web pages read its replies. See relay.js.
//
// Nothing to configure. Deploy once (see README "Meeting notes"):
//   npx supabase functions deploy granola-auth
//
// Request body: { path: 'register'|'device_authorization'|'token'|'revoke', payload: {...} }
// Response:     { status, body }  Granola's own reply, error replies included
//               or { error }      with a non-200 status when the request itself is refused
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { relayGranolaAuth, RelayError } from './relay.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'Use POST.' });

  // Only for people signed in to DayTask, so it isn't an open relay.
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') || '' } },
  });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return reply(401, { error: 'Sign in to DayTask first.' });

  let body: { path?: string; payload?: Record<string, unknown> };
  try { body = await req.json(); } catch { return reply(400, { error: 'Request body must be JSON.' }); }

  try {
    return reply(200, await relayGranolaAuth(String(body.path || ''), body.payload, fetch));
  } catch (err) {
    const status = err instanceof RelayError ? err.status : 500;
    return reply(status, { error: (err as Error).message || 'Granola sign-in failed.' });
  }
});
