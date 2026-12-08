// Supabase Edge Function: reads Trello cards for DayTask and sends a day's tracked time to Everhour,
// the Time Tracking Power-Up on your Trello boards.
//
// Why a server function: it keeps your Trello token and Everhour API key out of the app.
// They're stored as Supabase secrets.
//
// Secrets (set once, see README "Trello"):
//   TRELLO_KEY, TRELLO_TOKEN    your Trello API key and token (trello.com/power-ups/admin)
//   EVERHOUR_API_KEY            your Everhour API key (bottom of your Everhour profile page)
//   TRELLO_ALLOWED_EMAILS       DayTask sign-in emails allowed to use this (comma separated)
//
// Card:  { action: "card", card: "<short link>" }                          -> { card: { id, shortLink, name, desc, url, closed } }
// Time:  { action: "time", card: "<short link>", day: "YYYY-MM-DD", seconds } -> { ok, task, name, day, seconds }
// Either can answer { error } instead.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { fetchCard, uploadDayTime } from './trello.js';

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
  const allowed = (Deno.env.get('TRELLO_ALLOWED_EMAILS') || '')
    .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  if (!allowed.length) return reply(500, { error: 'TRELLO_ALLOWED_EMAILS is not set on the server (see README).' });
  const sb = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') || '' } },
  });
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return reply(401, { error: 'Sign in to DayTask first.' });
  if (!allowed.includes((user.email || '').toLowerCase())) return reply(403, { error: 'This DayTask account may not use the Trello link.' });

  let body: { action?: string; card?: string; day?: string; seconds?: number };
  try { body = await req.json(); } catch { return reply(400, { error: 'Request body must be JSON.' }); }

  const login = {
    key: Deno.env.get('TRELLO_KEY') || '',
    token: Deno.env.get('TRELLO_TOKEN') || '',
    everhourKey: Deno.env.get('EVERHOUR_API_KEY') || '',
  };
  try {
    if (body.action === 'card') return reply(200, { card: await fetchCard(login, String(body.card || ''), fetch) });
    if (body.action === 'time') {
      return reply(200, await uploadDayTime(login, { card: String(body.card || ''), day: String(body.day || ''), seconds: Number(body.seconds) }, fetch));
    }
    return reply(400, { error: 'Unknown action (use "card" or "time").' });
  } catch (err) {
    const status = typeof (err as { status?: number }).status === 'number' ? (err as { status: number }).status : 500;
    return reply(status, { error: (err as Error).message || 'Trello request failed.' });
  }
});
