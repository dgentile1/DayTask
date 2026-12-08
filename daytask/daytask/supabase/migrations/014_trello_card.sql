-- Run once in Supabase (SQL Editor -> New query -> Run), before opening the version of DayTask that uses it.
-- The Trello card a task is linked to (its short link, the 8 characters after /c/ in the card's URL).
-- Linked tasks can send their tracked time to Everhour on that card (see supabase/functions/trello).
alter table public.tasks add column if not exists trello_card text check (char_length(trello_card) <= 100); -- null = not linked
