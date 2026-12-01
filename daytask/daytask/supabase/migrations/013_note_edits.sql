-- Run once in Supabase (SQL Editor -> New query -> Run), after 012_meeting_notes.sql.
-- Your own edits to a meeting note's enhanced notes. Kept apart from Granola's text (summary),
-- so a later Granola sync never overwrites them and Undo edits can bring Granola's version back.
alter table public.meeting_notes add column if not exists edited_summary text; -- null = not edited
