-- Run once in Supabase (SQL Editor -> New query -> Run), after 015_checklists.sql.
-- Labels for checklists (Cabin Trip Packing). Their names live in user_settings (settings.checklistLabels);
-- a checklist stores the id of the one it's in. Adding a list to a label makes a copy, so each has its own row.
alter table public.checklists add column if not exists label_id text check (char_length(label_id) <= 100); -- null = My lists
