-- Run once in Supabase (SQL Editor -> New query -> Run), after 011_skylight_source.sql.
-- Meeting notes: Granola's enhanced notes, pulled by the desktop app, kept to read later.
-- Categories live in user_settings (settings.noteCategories); category_id refers to one of them.
create table if not exists public.meeting_notes (
  id                  uuid primary key default gen_random_uuid(),
  user_id             uuid not null default auth.uid() references auth.users(id) on delete cascade,
  granola_id          text not null,                          -- Granola's note id (not_...)
  title               text not null default '' check (char_length(title) <= 500),
  meeting_at          timestamptz,                            -- calendar start, else when the note was made
  attendees           jsonb not null default '[]'::jsonb,     -- [{name, email}]
  summary             text not null default '',               -- the enhanced notes, Markdown
  private_notes       text not null default '',               -- your own notes typed in Granola, Markdown
  web_url             text,                                   -- the note in Granola's web app
  granola_folders     jsonb not null default '[]'::jsonb,     -- folder names in Granola
  granola_updated_at  timestamptz,                            -- Granola's updated_at: the sync resumes after the newest
  category_id         text,                                   -- one of settings.noteCategories; null = uncategorized
  deleted_at          timestamptz,                            -- removed from DayTask; kept so a sync doesn't bring it back
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (user_id, granola_id)
);
create index if not exists meeting_notes_user_when on public.meeting_notes (user_id, meeting_at desc);

drop trigger if exists meeting_notes_touch on public.meeting_notes;
create trigger meeting_notes_touch before update on public.meeting_notes for each row execute function public.touch_updated_at();

alter table public.meeting_notes enable row level security;
drop policy if exists own_notes on public.meeting_notes;
create policy own_notes on public.meeting_notes for all
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

do $$ begin
  alter publication supabase_realtime add table public.meeting_notes;
exception when duplicate_object then null; end $$;
