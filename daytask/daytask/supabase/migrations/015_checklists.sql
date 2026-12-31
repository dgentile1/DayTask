-- Run once in Supabase (SQL Editor -> New query -> Run), after 014_trello_card.sql.
-- Checklists: lists you keep and reuse (groceries, packing). Checked items stay until you uncheck or delete them.
create table if not exists public.checklists (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 80),
  items       jsonb not null default '[]'::jsonb,         -- [{id, title, done, parent?}], in your order
  sort_key    double precision not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists checklists_user on public.checklists (user_id, sort_key);

drop trigger if exists checklists_touch on public.checklists;
create trigger checklists_touch before update on public.checklists for each row execute function public.touch_updated_at();

alter table public.checklists enable row level security;
drop policy if exists own_checklists on public.checklists;
create policy own_checklists on public.checklists for all
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
grant select, insert, update, delete on public.checklists to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.checklists;
exception when duplicate_object then null; end $$;
