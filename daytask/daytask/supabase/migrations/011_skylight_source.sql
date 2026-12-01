-- Tasks imported from Skylight Calendar (see supabase/functions/skylight).
alter table public.tasks drop constraint if exists tasks_source_check;
alter table public.tasks add constraint tasks_source_check check (source in ('manual', 'granola', 'skylight'));
