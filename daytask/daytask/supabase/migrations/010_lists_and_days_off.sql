-- Run once in Supabase (SQL Editor -> New query -> Run).
-- Your own lists besides Work, Home and App. Their names and settings live in user_settings;
-- a task in one stores the list's id (c- followed by letters and digits) as its context.
-- Days off and yearly holidays are settings only, so they need no change here.
alter table public.tasks drop constraint if exists tasks_context_check;
alter table public.tasks add constraint tasks_context_check
  check (context in ('work', 'home', 'app') or context ~ '^c-[a-z0-9]{4,16}$');
-- Time logged on tasks in your own lists (when that list has Timers on).
alter table public.time_entries drop constraint if exists time_entries_context_check;
alter table public.time_entries add constraint time_entries_context_check
  check (context in ('work', 'home', 'app') or context ~ '^c-[a-z0-9]{4,16}$');
