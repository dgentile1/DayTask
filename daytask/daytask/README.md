# DayTask

A daily task list for one person, on a Windows desktop (with an always-on-top toggle) and a phone, kept in sync. Work and home lists follow your work hours, and action items from Granola meeting notes can be imported.

Everything here runs on free tiers and personal accounts only: no company servers, no company sign-in.

## Assumptions

1. Single user (you). No sharing or multi-user features.
2. Desktop is Windows 10/11 (WebView2 runtime is already present on both). Phone is iPhone or Android; the phone app is the web app added to the home screen.
3. The phone must work on its own (weekends, desktop off), so sync goes through a hosted backend, not your PC.
4. A due date is a **deadline** and is optional. A task is listed from the moment it's added until it's checked off, whatever its due date, and due dates never change on their own.
5. Work hours are a single same-day block (for example 08:00 to 17:00). Overnight shifts aren't supported.
6. After work hours the home list goes on top and the work list waits below it for the next work day (Friday evening means Monday). This replaces the first version's behaviour of rewriting work tasks' due dates.
7. Due-date reminders: tasks within the number of days set in Settings (default 3) are marked and listed in a banner at the top of Tasks. The banner splits them under list headings in the same order as the lists on Tasks (Work first during work hours, Home first otherwise, then your own lists, then App), and the Windows notification lists them the same way ("Work: Order relay, due in 3 days"). The banner can be hidden and shown again like the task note. Once hidden it stays hidden (through minimizing and restoring, switching away and back, or a new day) until you press Show or close and reopen the app. Settings, Due date reminders chooses whether it starts Shown (default) or Hidden until you press Show each time the app opens; the choice syncs to all devices and takes effect on the next open. The desktop app shows a Windows notification each time it is opened, and at no other time. The phone shows reminders when you open the app; it can't notify while closed (see limitations).
8. "Notes" are the note on each task, editable at any time. There are no free-standing notes.
9. Subtasks are a one-level checklist inside a task. Each has a title, an optional due date and High/Normal importance (they share the task's Work/Home list). A subtask's due date counts for reminders and the calendar. Checking the last one offers to finish the task rather than finishing it automatically.
10. Priority only affects where a new task is first placed (high goes ahead of same-day normal). After that, your drag order wins.
11. Changing a task's due date keeps its manual position; changing work/home places it in the other list by due date.
12. You're on Granola's free plan and there is no verified automated Granola hookup (see below), so import is manual for now.
13. Subtasks start folded each time the app opens: only open subtasks that are High priority, overdue, due today or inside the due-soon window show under the task. The x/y pill (with "+N" for how many are tucked away) shows them all. Tasks with subtasks are tinted with their list's colour.
14. Settings, Lists adds your own lists besides Work, Home and App. They sit below Work and Home (in the order set there) and don't switch with work hours. Each can have Timers and Daily/Repeats on or off. Removing a list moves its tasks to Needs sorting. Needs migration 010.
15. Settings, Days off takes single days, date ranges and yearly holidays (a fixed date or a rule like "4th Thursday of November"). A day off works like a weekend: Home on top all day, Work waits for the next work day, "work days only" Daily tasks skip it, and a running timer stops at the end of the next real work day. Holidays on a weekend aren't moved.
16. Settings is a menu of five buttons, each with a one-line summary, and each opens a popup: **Work hours & time off** (work hours, end of the work day, days off, yearly holidays), **Tasks** (your lists, statuses, due date reminders, pinning Add a task), **Imports** (names that mean you, Skylight lists, pull on open), **Appearance** (theme and colors, plus window options in the desktop app) and **Account & About**. Each popup has **Save** and **Cancel**; Cancel, × and Esc throw away that popup's unsaved changes (including a color preview). The references below to "Settings, Lists" and so on mean the section inside the matching popup.

## Stack and trade-offs

| Part | Choice | Why | Trade-off |
|---|---|---|---|
| UI | One static web app (vanilla JS modules, no build step) | Same code on desktop and phone; nothing to compile | Hand-rolled rendering instead of a framework |
| Sync and storage | Supabase free tier (Postgres + auth + realtime) | Always on, free, phone works with the PC off, live updates in about a second | External account; free projects pause after about 7 days with no activity (daily use avoids it; unpausing is one click). Works offline: changes queue on the device and sync when back online |
| Hosting | GitHub Pages or Cloudflare Pages (free) | Static files, HTTPS (needed for the phone home-screen app) | GitHub Pages on a free account needs a public repo; the code holds no secrets (the anon key is public by design and row-level security guards the data). Use Cloudflare Pages for a private repo |
| Desktop | WinForms + WebView2 shell (about 150 lines of C#) | `TopMost` is one property in WinForms; tiny install; your stack | Windows-only. Electron or Tauri would be cross-platform but add a 100+ MB runtime or a Rust toolchain for one window flag |
| Drag and drop | SortableJS | Works with touch on phones; native HTML drag and drop doesn't | One small CDN dependency |

**Always-on-top.** A browser tab (or a web app installed from Edge or Chrome) can't float above other windows, which is why the desktop is a native shell around the web app rather than a bookmark. In the shell, toggle it with the **Keep on top** button in the header's top-right, **Ctrl+Shift+T**, or **Always on top** in the tray icon's right-click menu (which also has Show DayTask and Exit). The shell stores the setting and window position in `%APPDATA%\DayTask\desktop-state.json`.

**Window width.** The page's content is at most 640px wide by default, so the shell won't let the window get wider than that plus 16px (scaled for 125%/150% display scaling, and also when maximized). Height is unlimited. To allow a wider (or narrower) window, set **Maximum width** in Settings, Appearance (400 to 1600 pixels; desktop app only) and press Save: the window cap and the list width both follow it. It applies to that computer only and is stored in `desktop-state.json` as `MaxWidth`. Because of the cap, Windows Snap can't fill half the screen with the window and would leave it at the left of the zone, which for a right snap is the middle of the screen; the shell moves a snapped window against the edge it was snapped to (a centre column of a snap layout stays put, and so does a window stretched to the full height of the screen). `ContentMaxWidth` (the default) in `desktop/MainForm.cs` must match the fallback in `#app { max-width: var(--app-max, …) }` in `web/styles.css`; a unit test checks they agree.

**Versions.** The web app and the desktop shell each have a version number, because they are updated separately: the web app when you push (Cloudflare Pages deploys it), the shell when you rebuild it. **Settings, About** shows the web app version, the desktop app version (in the desktop app) and the site the page was loaded from. The shell's version is also at the top of the tray icon's right-click menu and in its hover text. The shell version includes the git commit it was built from, and "Debug" for a build run from Visual Studio. When you change something, bump the matching number:

- Web app: `WEB_VERSION` in `web/js/version.js`
- Desktop shell: `<Version>` in `desktop/DayTask.Desktop.csproj`

**Phone sync.** Both devices read and write the same Supabase tables and subscribe to row changes. Writes are last-write-wins per field, which is fine for one person.

**Offline.** The app works fully offline on phone and desktop:
- A service worker (`web/sw.js`) keeps the app's files on the device, network-first so updates arrive whenever you're online, falling back to the stored copy offline or when the network takes over 3.5 seconds. Libraries and the font are bundled in `web/vendor/` and `web/fonts/`, so nothing loads from other sites.
- Your tasks and settings are kept on the device (`localStorage`), and every change (add, edit, check off, reorder, subtasks, settings, Granola imports) is saved there first and queued in an outbox (`web/js/core/outbox.js`, `web/js/data/sync.js`). The queue is sent to Supabase in order as soon as there's a connection, survives closing the app, and is retried every 15 seconds.
- Only changed fields are sent, so an offline edit to a task's title and a phone edit to its note both survive. Edits to one task are combined, adding then deleting a task offline sends nothing, and a task whose save reply was lost isn't duplicated (tasks get their ID on the device).
- The header shows a short status under the connection dot, level with the work-hours line, in a fixed spot so the header never changes height: "Offline · 3 saved" (point at it for the full explanation), or "Syncing 2" if sending takes longer than about a second. Quick syncs, like a normal check-off, show nothing.
- The first time on each device, and signing in, need a connection. Signing out with unsynced changes asks first, because they would be lost. The desktop app works offline once it has opened once online.

## Granola integration: what was checked

What I could verify while building this:

- Claude's connector directory search returned no Granola connector (that search covers only part of the directory).
- I had no web access while building, so I could not read Granola's current docs or pricing page.

What I believe is true as of mid-2026, **unverified and possibly out of date**:

- Granola has an MCP server for AI assistants and integrations such as Zapier, Slack, Notion and some CRMs. Most automation features appear to be on paid plans.
- I'm not aware of a documented public REST API or webhooks for personal use.
- Granola's desktop app keeps a local cache file. Reading it works today for some people, but it is undocumented, can change without notice, and only exists on the computer running Granola.

So the build ships a **clearly labelled manual import** and isolates it so a real integration can be added later:

- `web/js/integrations/granola/parser.js` turns pasted notes into action items (pure function, unit-tested).
- `importer.js` decides what to add (assigned to you, open, not already imported) and creates tasks through injected storage functions.
- `sources.js` lists how notes can arrive. Every source hands the same payload `{ text, meetingTitle, meetingDate }` to `runGranolaImport()`.
- The desktop shell bridge already accepts `{ type: "granolaNotes", text, title, date }`, so a future local-cache reader in the C# shell would need no web changes.

To check before building an automatic source:

1. In Granola's settings and help center, look for an API, webhooks, or a Zapier "new note" trigger available on your plan.
2. If a Zapier (or similar) trigger exists, add a Supabase Edge Function that receives it and calls the same parser; the parser is plain JavaScript and runs there unchanged.
3. If only the local cache is available, add a reader to the desktop shell that posts `granolaNotes` to the web view, and accept that it may break on Granola updates.

### Meeting notes (Notes tab)

Granola's enhanced notes are kept in DayTask so you can read them later on any device and sort them into categories.

Checked on 2026-11-30 and 2026-12-01:

- Granola now **encrypts** its local cache (`%APPDATA%\Granola\cache-v6.json.enc`) and database (`granola.db`), so the old approach of reading `cache-v3.json` no longer works and isn't used.
- Granola's REST API (docs.granola.ai) needs a personal API key, and those are only for **Business or Enterprise** plans.
- Granola's official **MCP server** (`https://mcp.granola.ai/mcp`) works on **every plan**. It signs in with OAuth: DayTask registers itself (dynamic client registration) and uses a **device code**, so there's no key to create. `search_meetings` with `updated_after` lists meetings whose notes changed; `get_meetings` returns each one's enhanced notes (Markdown `<summary>`), your own notes, attendees, Granola folders and a link. The free plan sees the last 30 days of meetings and allows 10 `get_meetings` calls an hour (up to 10 meetings each).

How it works:

1. Settings > Imports or the Notes tab: **Connect Granola**. The desktop app opens Granola's sign-in page in your browser with a code; check the code matches and approve DayTask. The sign-in (a refresh token) is saved in `%APPDATA%\DayTask\granola-login.bin`, encrypted with Windows DPAPI for your Windows account. It never goes to the web page, Supabase or other devices. **Granola account** / **Manage** shows the connection and has Disconnect, which also tells Granola to forget it.
2. When the desktop app opens, every 15 minutes, and on **Sync now**, the page tells the shell the newest Granola update it already has. The shell asks MCP for meetings changed after that, reads them oldest change first, and hands them back in batches. If Granola's hourly limit is reached, it keeps what it read, says so on the Notes tab, and the next sync carries on from there.
3. The page saves them in the `meeting_notes` table (migration `012_meeting_notes.sql`). New notes are added. A note Granola changed is updated. Your category, and a note you removed, are never overwritten. If a save fails partway, the next sync carries on from the last note that was saved.
4. Every device reads the same table, so notes the desktop app pulled in show on the phone too. Coming back to DayTask (switching back to it on the phone) reloads the list, since live updates pause while the app is in the background.
5. **On a phone or in a browser** (no desktop app), the page talks to Granola itself. Granola's notes server (`mcp.granola.ai`) lets web pages read its replies, but its sign-in server (`mcp-auth.granola.ai`) doesn't (it answers the browser's preflight, then leaves the CORS header off the real reply), so the four sign-in calls (register, device code, token, revoke) go through a small Edge Function, `granola-auth`, that passes them to Granola and hands back the reply. It stores and logs nothing, only accepts those four Granola paths, and only for someone signed in to DayTask. Deploy it once; see **Phone sync setup** below. **Connect Granola** on the Notes tab (or Settings > Imports) shows a code and an **Open Granola to approve** link; approve it in Granola's page and come back, and it finishes by itself. The sign-in is kept in that browser's storage, for that DayTask account only, and is removed when you sign out of DayTask or press **Granola account** > **Disconnect this device**. It syncs the same way as the desktop app: when DayTask opens, when you come back to it (at most every 5 minutes), every 15 minutes while it's on screen, and on **Sync now**. Each device connects on its own; on Granola's free plan they share the 10 reads an hour. Two devices syncing at once can't add a note twice (`unique (user_id, granola_id)`).

On the Notes tab: your categories are in a pane on the left (**All notes**, each category with its count, **Uncategorized**); pick one to filter. The notes are on the right, newest first, grouped by day (Today, Yesterday, then the date), each with who was there, its time, and a category pill: tap the pill to put the note in a category (or take it out) without opening it. The search bar and the Granola status sit above the notes. Search covers titles, attendees and category names, and also the notes' text when online. **Edit** in the pane renames categories, reorders them (drag the dots, or the arrows), adds and deletes them. On a phone the pane folds into one button above the list that shows the category you're in; tap it for the full list. A new version of the app loads by itself when you come back to it (unless you're in the middle of an edit), so a phone that keeps DayTask open doesn't stay on an old one. Categories are stored with your settings, so they sync to every device. Deleting a category makes its notes Uncategorized. A new note in a Granola folder with the same name as one of your categories goes straight into that category. Open a note to read it, with your own Granola notes under **My notes**. From there you can change its category, **Edit** it, send its action items through the import below (**Add my action items to Tasks**), open it in Granola, or **Remove** it from DayTask (Undo is offered; the note stays in Granola).

**Editing a note.** **Edit** opens the enhanced notes as text (Markdown: `- ` bullets, `### ` headings). Fix a name or an owner, for example change `- Send the quote by Friday` to `- Derrick: Send the quote by Friday`, then **Save** (or Ctrl+Enter) and press **Add my action items to Tasks**, which reads your edited version. Edits are stored in DayTask only (`edited_summary`, migration `013_note_edits.sql`); Granola isn't changed. They're kept beside Granola's text, so a later Granola sync never overwrites them. An edited note says **Edited in DayTask**, with **Show Granola's version** to compare and **Undo my edits** to go back. Search also covers your edited text.

**Phone sync setup (once).** From the folder with `supabase/` in it (needs Node.js; your project ref is the part of your Supabase URL before `.supabase.co`):

```
npx supabase login
npx supabase link --project-ref YOUR-PROJECT-REF
npx supabase functions deploy granola-auth
```

It needs no secrets. Until it's deployed, Connect Granola on a phone says the sign-in helper isn't set up.

Code: `desktop/GranolaSync.cs` (sign-in, encrypted login store, MCP client, sync, Granola window), `web/js/integrations/granola/mcp.js` (the same sign-in, MCP client and sync for phones and browsers; tested with a stand-in for Granola), `supabase/functions/granola-auth/` (the sign-in relay; `relay.js` is tested), `web/js/integrations/granola/notes.js` (what to keep, filtering, grouping; pure, tested), `web/js/core/markdown.js` (safe Markdown rendering; tested).

### How the import reads notes

It looks for an action-items heading (Action Items, Next Steps, To-dos, Follow-ups, with or without `#`) and reads bullets until the next section. Owners are recognised as `Derrick: …`, `Derrick to …`, `… (Derrick)`, `[Derrick] …`, `@Derrick`, a `**Derrick**` label, or a `- Derrick` bullet with items indented under it. Indented sub-bullets become the task's note, along with the meeting title. Checked-off items (`[x]`) are skipped. `by Friday`, `tomorrow`, `by 11/5`, `by Nov 5`, `EOD` and `next week` set the due date. `#work` or `#home` sets the list; otherwise the task lands in **Needs sorting** and asks Work or Home. Items for other people or with no owner are listed with an Add anyway button. Re-pasting the same notes doesn't create duplicates. If there's no action-items heading, only checkbox lines are read. The names that count as you are set in Settings.

## Skylight integration

The **Import** page has a **Pull from Skylight** button. It adds your unfinished Skylight Calendar chores (the chore chart, called Tasks in newer Skylight apps) to **Home** as **High** priority, plus unfinished items from any Skylight lists you name in Settings > Imports. Pressing it again only adds new ones.

What it pulls:
- Chores assigned to the chore-chart profiles named in Settings > Imports > "Names that mean you" (Derrick by default).
- One-time chores that are overdue (up to 90 days back) or due in the next 30 days, with their due date.
- Repeating chores: only the next one from today on, so a daily chore is one task, not dozens. Once it's checked off (in Skylight or DayTask), the next pull brings the next one.
- Items on the lists named in "Skylight lists to include" (none by default). These have no due date.
- Each task's note says where it came from, and it shows a Skylight label.
- A chore's own note from Skylight (its description) goes into the task's note, under the "From Skylight (...)" line. Chores imported before notes came across get theirs filled in.

**Names and notes stay in step both ways (chores only).**
- Rename a Skylight chore in DayTask, or edit its note, and the change goes to Skylight. Only the part of the note under the "From Skylight (...)" line is sent; that line stays in DayTask. A repeating chore is changed as a whole series (`apply_to: all`), never just one day: editing one occurrence can split the series into a new chore in Skylight.
- A name or note changed in Skylight comes into DayTask on the next pull. The latest change wins: an edit in DayTask still waiting to be sent is kept, and once it's sent a later change in Skylight comes back.
- How DayTask tells which side changed: it keeps a fingerprint of the name and note both sides last agreed on (in the import log). On a pull, if DayTask's copy still matches, Skylight's change is taken; if not, it was edited in DayTask and never sent (edits from before this feature), so it's sent once.
- Edits are sent from the same device queue as check-offs, after the same 3-second pause, offline included. A task open in the editor isn't updated until the next pull. Refused edits show in the red box.
- The edit call (`PUT /api/frames/{frame}/chores/{id}` with `summary` and `description`) is from community clients (skycli, skylight-mcp) and tested only against a fake.
- In Home they sit in their own **Skylight** block, between Daily and the regular Home tasks (also on the Calendar). You can reorder them within the block, and fold it up with its ▾ (remembered on each device). Overdue ones stay in the block, marked Overdue, rather than joining Home's pinned carried-over tasks. A Skylight task moved to another list becomes a normal task there.

It also pulls on its own each time the app opens (every device; turn it off in Settings > Imports > "Pull from Skylight when the app opens"). That pull is quiet: a message only when tasks were added, and it's skipped when the device is offline. If any pull fails, a red box above the due-soon list on Tasks says why, until you close it or a later pull works. Each Skylight task gets the same id on every device, so two devices pulling at once can't both add it.

If you delete a Skylight task in DayTask, the next pull brings it back (it's still unfinished in Skylight). A task you checked off isn't brought back. Undo after a delete keeps the import record pointing at the restored task, so it isn't added twice.

**Checking off goes both ways (chores only).**
- Check off a Skylight chore in DayTask and it's checked off in Skylight. Uncheck it (or press Undo) and it goes back to not done there. For a repeating chore, only that day's one changes, never the whole series.
- It's sent about 3 seconds after you click, so a quick Undo sends nothing extra. Changes wait on the device in their own small queue (not the main outbox, so Skylight being slow can't hold up your tasks): offline, they're sent once you're back online, even after closing the app. A failed send is retried every minute (every 10 minutes if Skylight refused the sign-in).
- A chore checked off in Skylight is checked off in DayTask on the next pull (when the app opens, or Pull from Skylight). A chore with a DayTask change still waiting to go to Skylight is left alone: your newer change wins.
- A chore un-checked in Skylight reopens its task in DayTask on the next pull (tasks checked off in the last 90 days). Only check-offs DayTask knows were in Skylight too can be reopened this way (ones that reached Skylight, or came from it; recorded as a fingerprint in the import log). Chores checked off in DayTask before check-offs went to Skylight (v1.16.0) are still open there, so they're left alone rather than all coming back.
- If Skylight refuses a check-off (for example the chore was deleted there), a red box above the due-soon list on Tasks says which task and why. The task stays checked off in DayTask.
- Skylight list items (like a grocery list) are still one-way: checking one off in DayTask doesn't change Skylight.
- The "mark done" call (`PUT /api/frames/{frame}/chores/{id}/completions` with `status: complete` or `pending` and the occurrence's `instance_date`) is taken from two community clients (skylight-mcp, which notes it was tested live, and skycli). It's tested here only against a fake Skylight, so the first real check-off is the real test.

**Sign-in.** Skylight retired its old email/password sign-in in late 2026 (it now answers "This version of Skylight is no longer supported"). The function signs in the way Skylight's app does: it opens Skylight's sign-in page, posts your email and password, catches the one-time code Skylight redirects back with, swaps it for an access token, and sends `Skylight-Api-Version: 2026-10-15` on every call. These details come from community clients (pyskylight, skylight-mcp), not from Skylight. If Skylight changes the version again, set the secret `SKYLIGHT_API_VERSION` to the new value.

**Fallback if automatic sign-in stops working:** sign in at https://app.ourskylight.com in a desktop browser, open the developer tools (F12), and copy the access token the site uses (Network tab: the `Authorization: Bearer ...` header on any `/api/` request). Save it as the secret `SKYLIGHT_TOKEN`. The function then uses it instead of signing in. Tokens expire (about a day, per community reports), so this is a stopgap: remove `SKYLIGHT_TOKEN` to go back to email and password.

**Unofficial API.** Skylight has no public API. This uses the private API the Skylight phone app uses (`app.ourskylight.com`), so it can stop working if Skylight changes it. I couldn't reach Skylight while building this, so the request and response shapes are from what's publicly known about that API and are tested only against a fake. If the first real pull fails, the error message says which step failed (login, calendars, profiles, chores, lists).

How it fits together:
- `supabase/functions/skylight/` is a Supabase Edge Function. Browsers can't call Skylight directly, and this keeps your Skylight password out of the app. `skylight.js` holds everything that knows Skylight's API (unit-tested with a fake); `index.ts` checks you're signed in and allowed, then calls it.
- `web/js/integrations/skylight/importer.js` turns the items into tasks and skips ones already imported (same import log as Granola).

### Skylight setup (once)

Needs Node.js. Run these from the folder with `supabase/` in it. Your project ref is the part of your Supabase URL before `.supabase.co` (see `web/config.js`).

1. Run `supabase/migrations/011_skylight_source.sql` in the Supabase SQL Editor. It lets tasks be marked as from Skylight.
2. Log in and link the project:
   ```
   npx supabase login
   npx supabase link --project-ref YOUR-PROJECT-REF
   ```
3. Store your Skylight login and who may use it as secrets. `SKYLIGHT_ALLOWED_EMAILS` is the email you sign in to DayTask with:
   ```
   npx supabase secrets set SKYLIGHT_EMAIL="you@example.com" SKYLIGHT_PASSWORD="your-skylight-password" SKYLIGHT_ALLOWED_EMAILS="you@example.com"
   ```
   If your Skylight account has more than one calendar, also set `SKYLIGHT_FRAME="Calendar name"`; otherwise the first one is used.
4. Deploy the function:
   ```
   npx supabase functions deploy skylight
   ```
5. In DayTask: Settings > Imports, check your name and add any list names, Save. Then Import > **Pull from Skylight**.

**Already set up before check-offs went both ways (v1.16.0), chore notes (v1.17.0) or two-way names and notes (v1.18.0)?** Redeploy the function (step 4), or let the GitHub Action below do it. No new secrets or database changes.

To change the Skylight password later, repeat step 3 (no redeploy needed).

**Automatic deploys (optional, works from a phone).** `.github/workflows/deploy-skylight.yml` redeploys the function whenever its code changes on main, so you don't run step 4 again. Set it up once: create a token at supabase.com/dashboard/account/tokens, then in GitHub open the repo's Settings > Secrets and variables > Actions > New repository secret, name it `SUPABASE_ACCESS_TOKEN` and paste the token. To deploy right away (or retry), open Actions > "Deploy Skylight function" > Run workflow. It deploys with Verify JWT off, since the function checks your sign-in itself.

## Trello

**Import a card.** Paste a Trello card link (`https://trello.com/c/AbCd1234/...`) into **Add a task** and press Add: the task gets the card's name and its description as the note, and is linked to the card. Pasting a link into a task's name in its editor does the same for that task (a note you already wrote stays, with the card's description under it; **Undo** puts it back). A card that's already an open task isn't added twice: that task opens instead. Linked tasks show a **Trello ↗** button on their row. In Work they're grouped in a **Trello** block right after Daily (like Skylight in Home): in your own order (drag to reorder), folding up on its own, and only there while at least one open Work task is linked. Trello tasks are always Work tasks that don't repeat: a link added with another list or Daily picked still goes to Work, filling a Home or App task from a link moves it to Work, and a linked task's editor has no list buttons (**Unlink** to move it elsewhere). A linked task saved in another list before v1.19.2 shows in the block too.

**Open the card to enter your time.** A linked task has a **Trello ↗** button on its row, and its editor has **Open Trello card ↗**, today's time on the task and **Unlink**. Opening the card takes you to Trello (the desktop app opens it in your browser), where you enter the time by hand in the board's time tracking Power-Up. Today's time counts the task plus its subtasks (and corrections on the Time tab), and it also shows in a message when you open the card from DayTask. DayTask doesn't send time anywhere: the board uses Everhour's Trello-only Power-Up, which works without Everhour accounts and has no documented API for adding time.

**Let Claude enter the time.** The Time tab has a **Copy for Claude** button next to the week total (the week shown, up to today) and on each day (that day only); they appear when a Trello card has time on those days. It copies a prompt to paste into Claude with Claude in Chrome. The prompt tells Claude to use each card's **Time Tracking → Add time** button, with rules (skip a card whose link doesn't open or whose title doesn't match, add time to an archived card like any other and leave it archived, open the card's **Edit time** before adding and, if you already have an entry on that date, compare: the same time is left alone (and reported as up to date), a higher time replaces the entry's time and comment (no second entry), a lower time is left alone and reported, and more than one entry on that date is reported without changes; open **Edit time** again after adding or changing to check there's exactly one entry for that date (and stop if not); never delete an entry, change its date or touch anyone else's; change nothing else on the card, stop rather than retry when something looks wrong, and finish with a table of what was added or changed (with the old time for a change) and what was left alone or skipped), then a table with one row per card per day: card link, card name, date (MM/DD/YYYY), time and comment.
- **Time** is whole hours: the task plus its subtasks that day, rounded down unless more than 10 minutes past the hour (1h 10m is 1h, 1h 11m is 2h, 25m is 1h). 10 minutes or less isn't entered.
- **Card name** is read from Trello when you press the button, so it matches the card's title; a card that can't be read (offline, say) gets the task's name.
- **Comment** lists the subtasks that had time that day, or is blank.
- The message after copying says what was left out (time on tasks with no card, or 10 minutes or less), and when a running timer means today is the time so far.
- Only open tasks and today's done ones are on the device, so pressing the button also reads, from the database, the tasks that have time on those days but aren't loaded (finished on an earlier day): a card task you finished on Tuesday is still in Friday's prompt. Offline, they can't be read: the message says how many were left out.


**Time on tasks with no card.** On the Time tab, under each task that has no card of its own (not Home tasks), a dropdown says where that day's time goes when you copy for Claude. It's chosen per task per day and syncs with your settings:
- **Not sent to Trello** (the default): left out, as before.
- **A card**: the Trello cards you've worked on that week (by their task's name). The task's time (and its subtasks') is added to that card's time that day, in one row, and the task's name goes in the comment.
- **Split between active cards**: all of a day's "split" time is added up, made whole hours (same rounding), and shared as evenly as whole hours allow between random cards from the **Development** board's working lists: Coach Configs In Progress, Ready for Peer Review, Peer Review in Progress, Peer Review Fixes, Corrections & Improvements, Back from Testing and Passed Testing (open cards, whoever is on them). How many cards is set on the Time tab ("Split time goes to 2 random active cards each day", 1 to 10), shown once a task in that week is split. The picks are random but the same each time you copy the same day (as long as the cards in those lists haven't changed), so copying twice doesn't move the hours around. A picked card that already has time that day gets the split hours added to its row. Split tasks aren't named in the comment (a picked card's own subtasks still are).

The active cards are read from Trello when you copy (only when there's split time). If they can't be read, the split time is left out and the message says why; it also names any of the seven lists it couldn't find on the board. Board and list names are in `ACTIVE_BOARD` and `ACTIVE_LISTS` in `trello.js` (case, spacing, "&" vs "and" and a trailing "board" don't matter).

Logic: `claudeTimePrompt`, `pickCards` and `shareHours` in `trello.js` (pure).

**How it works.** `supabase/functions/trello/` is a Supabase Edge Function, so your Trello token stays on the server. `trello.js` reads the card from Trello (`GET /1/cards/{id}`, unit-tested against a fake), and for splitting time, the active cards (`GET /1/members/me/boards`, then `GET /1/boards/{id}/lists` with their open cards); after updating to v1.23.0, deploy the function again (`npx supabase functions deploy trello --no-verify-jwt`) so it has the active-cards request; `index.ts` checks you're signed in and allowed. The link itself is the task's `trello_card` column (the card's short link).

### Trello setup (once)

Run these from the folder with `supabase/` in it (after `npx supabase login` and `link`, see Skylight setup).

1. Run `supabase/migrations/014_trello_card.sql` in the Supabase SQL Editor **before** opening DayTask v1.19.1 or later (the app reads the new column).
2. Get a Trello API key and token: at https://trello.com/power-ups/admin create a Power-Up (any name), open its **API key** page, copy the key, then follow the **Token** link there and allow access.
3. Store them, and who may use them (the email you sign in to DayTask with):
   ```
   npx supabase secrets set TRELLO_KEY="..." TRELLO_TOKEN="..." TRELLO_ALLOWED_EMAILS="you@example.com"
   ```
4. Deploy the function (it checks your sign-in itself):
   ```
   npx supabase functions deploy trello --no-verify-jwt
   ```

## Project structure

```
daytask/
  README.md
  package.json                  test script (node --test)
  supabase/schema.sql           tables, row-level security, realtime
  supabase/functions/skylight/  Edge Function: logs in to Skylight, returns your chores
  supabase/functions/trello/    Edge Function: reads Trello cards
  supabase/functions/granola-auth/  Edge Function: passes phone Granola sign-in calls to Granola
  web/                          the app (deploy this folder)
    index.html  styles.css  manifest.webmanifest  icon.svg
    config.js                   your Supabase URL and anon key
    sw.js                       service worker: app files on the device for offline use
    vendor/                     bundled supabase-js 2.45.4 and SortableJS 1.15.2
    fonts/                      bundled Atkinson Hyperlegible (SIL OFL)
    js/
      app.js                    UI: views, events, rendering
      host.js                   bridge to the desktop shell
      core/dates.js             date helpers (pure)
      core/schedule.js          work hours, due status, ordering (pure)
      core/subtasks.js          subtask checklist helpers (pure)
      core/colors.js            colour contrast for custom colours (pure)
      core/daily.js             daily (repeating) task rules (pure)
      core/timer.js             time tracking rules (pure)
      core/markdown.js          meeting notes' Markdown to safe HTML (pure)
      theme.js                  applies theme and colours to the page
      data/store.js             Supabase reads, writes, realtime
      data/sync.js              offline-first layer: device copy, outbox, sending
      core/outbox.js            outbox rules (pure)
      integrations/granola/
        parser.js               notes to action items (pure)
        importer.js             action items to tasks
        sources.js              import sources registry
        notes.js                Granola MCP meetings to notes, categories, filtering (pure)
        mcp.js                  Granola sign-in and sync from the page (phone, browser)
      integrations/skylight/
        importer.js             Skylight items to Home tasks
        push.js                 check-offs back to Skylight: device queue, and ones checked off there
      integrations/trello/
        trello.js               card links, filling a task from a card, today's time per task (pure)
  desktop/                      Windows always-on-top shell
    DayTask.Desktop.csproj  Program.cs  MainForm.cs  DesktopSettings.cs  desktop.json
    GranolaSync.cs              Granola MCP sign-in (device code, DPAPI), client, sync
  tests/
    schedule.test.js  granola.test.js     unit tests
    e2e/run.py  e2e/fake-supabase.js      browser test, two devices
```

## Setup

### 1. Supabase (free)
1. Create a project at supabase.com with a personal account.
2. SQL Editor, New query: paste `supabase/schema.sql`, Run.
3. Authentication, Users, Add user: your email and a password (tick auto-confirm).
4. Authentication settings: turn off new sign-ups so no one else can register.
5. Project Settings, API: copy the Project URL and the anon public key.

**Upgrading an existing database:** run the files in `supabase/migrations/` you haven't run yet, in order, in the SQL Editor: `002_optional_due_date.sql` (optional due dates), `003_subtasks.sql` (subtasks), `004_start_date.sql` (start dates), `005_daily_tasks.sql` (daily tasks), `006_status.sql` (status), `007_time_tracking.sql` (time tracking: a new table), `008_subtask_timers.sql` (subtask timers), `009_app_list.sql` (App list), `010_lists_and_days_off.sql` (your own lists, days off) `011_skylight_source.sql` (Skylight import), `012_meeting_notes.sql` (meeting notes: a new table), `013_note_edits.sql` (editing meeting notes) and `014_trello_card.sql` (Trello cards). Running the updated `schema.sql` again does the same thing.

### 2. Configure
Put both values in `web/config.js`.

### 3. Run locally
Requires Node 20 or newer.
```
npm test          # unit tests
npm run serve     # http://localhost:5173
```
Open it, sign in, add a task. (ES modules need a web server; opening `index.html` as a file won't work.)

### 4. Host it (free)
Pick one:
- **Cloudflare Pages** (works with a private repo): connect the repo, no build command, output directory `web`.
- **GitHub Pages** (public repo on a free account): Pages can only serve the repo root or `/docs`, so rename `web/` to `docs/`, then Settings, Pages, deploy from branch, folder `/docs`. Update the paths in `tests/e2e/run.py` if you rename.

Note the resulting `https://` URL.

### 5. Phone
Open the URL in Safari (iPhone) or Chrome (Android), sign in, then Share, Add to Home Screen (or the browser menu's Install app).

### 6. Desktop
Requires the .NET 10 SDK (or change `TargetFramework` to `net8.0-windows`).
1. Set `appUrl` in `desktop/desktop.json` to your hosted URL (or `http://localhost:5173/` while testing).
2. `cd desktop` then `dotnet run`, or `dotnet publish -c Release -r win-x64 --self-contained false` and pin `DayTask.exe` to the taskbar or Startup folder.
3. Sign in once; the session is kept in `%LOCALAPPDATA%\DayTask\WebView2`.

## How the scheduling rules work

All rules live in `web/js/core/schedule.js`:

- **Pinned header:** the header (date, work hours, timer, sync status) and the tab bar stay at the top while the page scrolls. Jumping to a task or a field lands below them, and on phones that draw under the status bar that strip is filled with the header colour.
- **Pinned Add a task:** on Tasks and Calendar the Add a task form stays under the tab bar too. **Settings, Tasks, Add a task** picks how: **Stays at the top, just the box and Add until you start typing** (the default: once the form has scrolled up under the tabs it shrinks to the box and the Add button, and its list, priority, Daily, Status, date and note options come back as soon as you type in the box or move into them, then fold away again once it's empty and you've moved on), **Stays at the top, all of it**, or **Scrolls away with the list** (as before v1.20.0). The choice syncs to all your devices. The list under it doesn't jump when it shrinks or grows, focusing the box never scrolls the page, and jumping to a task lands below the form.
- **Search as you type in Add a task:** typing two or more characters in the Add box also searches your tasks, so you can see whether you've already added something. On Tasks the lists narrow to the tasks that match (every list opens while you search, dragging is off, and the due-soon banner and hints step aside), with a line saying how many match. Matches that aren't on the list today (a task that starts later, or a daily task that isn't on today) appear in an **Already added** box at the bottom of the form; on the Calendar tab that box lists every match, up to five. Every word you type has to start a word in the task's name or status, or in one of its subtasks ("inv cli" finds "Send invoice to client"); case, accents and apostrophes don't matter, and the matching words are highlighted. **Enter still adds the task.** ↓ ↑ pick a match (the Already added box first, then the list) and Enter opens it: the search clears and the task opens in its list, or on its start day on the Calendar. Escape drops the pick, then clears the box and puts the list back where you'd scrolled to. A pasted Trello or web link isn't searched. Only open tasks and today's done ones are on the device, so older finished tasks aren't searched. Logic: `web/js/core/search.js` (pure).
- **Mode:** work during work hours on work days, home otherwise. The header band is blue in work mode and green in home mode; the matching list is shown first, the other below it.
- **What's listed:** every open task, from when it's added until it's checked off. Due dates are never changed automatically.
- **Due status:** overdue, due today, due within the reminder window (Settings, 0 to 30 days), or later. The first three appear in the banner and, on desktop, in a Windows notification each time the app is opened.
- **App list:** a third list next to Work and Home, for ideas and updates for this app. Choose **App** in the add form, a task's editor or the "Which list?" question on imported items. App tasks get their own section below Work and Home (shown once it has tasks) and work like other tasks (notes, status, subtasks, due and start dates, priority, Calendar with their own dot, reminders, carry-over timed like Home, dragging), except there are no timers and no Repeats. Moving a task to App turns off its repeat and stops its timer. The App colour is in Settings, Colors.
- **Time tracking:** each task row has a ▶ button showing today's time on that task. Pressing it starts a timer (the button becomes ■ and counts up), and starting a task again adds to its time. **Several timers can run at once**: if any timer is running, ▶ opens a popup listing the running timers with a Stop box ticked beside each; untick any you want to keep running alongside (the button reads "Stop 1 and start" or "Start alongside"), or Cancel. A running task's ■ stops just that timer. The header shows the newest timer with "+N" when more are running; tapping it stops the timer, or with several running lists them to stop one or all. Overlapping time counts for each task; checking off, deleting or dropping a task into another stops its timer. Each timer still running when its work day ends (the moment the lists switch to Home, so Extend day and Switch to Home count) stops at exactly that time, even if the app was closed then; one started after work hours stops at the end of the next work day. Time is saved per day in `time_entries`; a timer that crosses midnight is split between the days. The **Time** tab shows a Monday-to-Sunday week with ‹ › to look back: each day's tasks and totals, the week total and totals by task. Tap a time to correct it (h:mm, 90m or 1.5h); the difference is kept as one correction per task per day, so the timer records aren't rewritten. "+ Add time" logs time you didn't time. **Subtasks have their own timers**: each open subtask in the list has its own ▶ button and its own time, which is not added to its task's time. Only one timer runs at a time across tasks and subtasks, so starting either stops the other. Checking off or deleting a subtask stops its timer. On the Time tab subtasks are listed indented under their task with their own (correctable) times, and "+ Add time" can pick a subtask; day and week totals include task and subtask time. Timers work offline and sync like everything else. Logic: `web/js/core/timer.js` (pure).
- **Status:** a **Status** toggle sits with the other options in the add form; in the task editor and on each subtask row the **Status** button sits right of the name. Off (the default), there's no Status box; on, a Status box appears right of the name (which shrinks), ready to type. Turning the toggle off, or clearing the text, removes the status; anything that already has a status shows its box and the toggle on. In the task editor and on subtask rows a **×** sits right of the Status box instead of the button: with text in the box it empties it (the box stays, ready for another), and with the box already empty it removes the status and brings the Status button back. The × only ever touches the status. To get rid of a subtask, use **Delete** at the right end of its Due / High row: it's removed for good, with Undo in the message for a few seconds (it comes back in the same place, with its time). Finished subtasks you want to keep a record of go to **Archive** instead. A status (up to 60 characters, e.g. "Waiting on parts") shows as a pill to the right of the name in the list, level with it; long ones are shortened to fit with the full text on hover. Leave the box blank and nothing shows. Tap a pill to jump to its Status box. A task's status is kept if it's dropped into another task as a subtask. The Status colour is in Settings, Colors.
- **The status list:** tapping a Status box, typing in it, or pressing ↓ opens the list: your own statuses first, then any already in use. Landing in the box doesn't open it on its own, so the Due date and list buttons underneath stay reachable. Typing filters it the way it always has, but the whole list stays below an "All statuses" divider, so a status you can't spell from memory is still one tap away (and when nothing matches, the full list is still there). ↑ ↓ move, Enter or a tap picks, Escape puts the list away and keeps what you typed. In a task's or subtask's Status box, Enter also saves and leaves the box (whether or not you picked from the list); in the Add a task form, Enter adds the task. **Settings, Statuses** holds the list offered first, one per line, in your order: it starts as In progress, Waiting, Blocked, On hold, Needs review, there's a button to put that standard list back, and on save it's tidied, de-duplicated (ignoring case) and capped at 40. Empty it and you're offered only the statuses you've used.
- **Daily tasks:** tasks that repeat. Turn on **Daily** in the add form, or set **Repeats** in a task's editor to Every day or Work days only (new daily Work tasks default to work days, Home to every day). They appear in a **Daily** section at the top of the Work or Home list, shown only once there's at least one, with "N of M done today". Checking one off crosses it off for today only; it's unchecked again the next day, and its subtasks start fresh each day too. Work-days-only tasks rest on days off. They can be reordered by dragging within Daily, have no due or start date, and stay out of reminders and carry-over. On the Calendar they appear on every day they repeat from the day they were added (one Daily-coloured dot per day), in a Daily block at the top of the day's Work or Home list; they can be checked off there only on today, and other days show them unchecked with fresh subtasks. Setting Repeats back to "Doesn't repeat" returns a task to the normal list. The Daily colour is in Settings, Colors.
- **Extending the work day:** near the end of work hours an **Extend day** button appears in the header beside "Work hours until…", with a picker for the default amount, common amounts or a custom number of minutes. Pressing it pushes today's work end out (the header says "(extended)") and keeps Work on top; the button comes back near the new end, so a day can be extended more than once. If it isn't pressed, Home goes on top when the button's time is up and the button disappears. Settings, End of the work day sets how many minutes before work ends the button appears (default 15), how many minutes after work ends it stays up before switching (default 0: the switch is exactly at your end time; more keeps Work on top that long past it). Changing when the button appears doesn't move when it goes away. (Before 1.11 the second setting counted from when the button appeared; saved values are converted so the switch time doesn't change.), and the default amount (default 30 minutes). **Home tasks go on top** picks when the lists flip: *When the Extend day button goes away* (the default, as above) or *When work hours end*, which puts Home on top right at your end time while the button stays up for the rest of its time; pressing it then puts Work back on top until the new end. From your usual end time until the work day is over, **Done for today ✕** sits in the header, also while you're working an extension (so you can leave before it's up), and goes once you press it or the Extend day button goes away without being pressed again. It ends the work day right then: Home goes on top, the button doesn't come back today, and running timers stop (Reset lists for today's hours in Settings undoes it). Carry-over and the next-work-day Calendar preview use the actual switch time. The extension syncs to all devices. Opening the app while an extension is what's keeping Work on top asks whether to **Keep working until** the new time or **Switch to Home tasks** (which ends the work day there).
- **Collapsing lists:** on Tasks, the Work, Home and App headings fold their list away and back (the ▾ arrow; the count stays showing), remembered per device. Only the list on top starts open: when Work goes on top (work starts, or Extend day puts it back) Work opens and every other list (Home, your own lists, App) folds away; when the work day ends and Home goes on top, Home opens and the rest fold. The same happens each time the app opens. Lists you open or fold by hand stay that way until the next swap or until the app is closed and opened again. Needs sorting is always open. The Skylight block inside Home keeps its own fold.
- **Pushing the end out after the switch to Home:** if the day has already switched to Home and a change of settings puts you back in work hours (a later work end, a longer button window, or the same change made on your other device), a popup asks "Your work day now ends at 6:00 PM. Move your Work tasks back to the top?" with **Move Work to the top** (also Enter) or **Stay on Home**. When the change was just saved on this device, the × in the corner, "Cancel, I entered the wrong time" and Escape all undo the save: the previous hours are put back and Settings keeps what you typed so you can fix it. When it came from your other device, × just closes it and Work stays on top. A later work end also replaces an earlier "Switch to Home tasks" for that day. Pulling the end in never asks.
- **Reset lists for today's hours:** a button in Settings, End of the work day. It clears today's Extend day or Switch to Home choice so which list is on top (and when today's work day ends) follows the work hours exactly, saving any unsaved changes in the form first. A line above it says what's on top right now and why. Your own task order and due dates aren't touched.
- **Carried over:** a task not checked off in time is pinned to the top of its list, marked "Carried over" with its overdue label. Work tasks carry over when work hours end on their due date (or, for a due date on a non-work day, once that day has passed); home tasks once their due date has passed. A task also carries over if one of its unchecked subtasks is past due. Carried-over tasks are ordered most overdue first, then by your drag order; other tasks can't be dragged above them. Dropping a task on the first regular task's top edge, or on the bottom edge of the last carried-over task, puts it first among the regular tasks (its position is worked out from same-group neighbours only, since carried-over tasks sit on top whatever their place in your order). It continues every day until the item is checked off or its due date is moved later. Due dates are never changed automatically.
- **Placement:** a new task goes before the first task in its list that is due later (tasks with no due date count as latest; high priority goes ahead of same-day normal). Dragging sets a position between its neighbours and never re-sorts anything else.
- **Lists:** Work, Home, and Needs sorting are separate; drag works only within a list.
- **Subtasks:** open a task to add, rename, remove or drag-reorder its subtasks (Enter adds one and keeps the cursor there for the next), and to set each one's due date and High priority. Open subtasks with a due date appear in the due-soon banner and the desktop notification (shown with their task's name), sorted by date with High first on the same day, and put their task on the calendar on that date. The "Add a subtask" row has its own optional due date, so a subtask can be dated as it's added. A task with no due date of its own shows its next subtask deadline in the list ("Next: Order parts, due tomorrow").
- **Subtask order:** a due date decides where a subtask lands when it's set or changed (ahead of later-dated and undated ones, after others due the same day); after that your drag order wins, so an undated or later-dated subtask can be moved above dated ones and stays there. Checked-off subtasks drop to the bottom; unchecking one slots it back in by its date. Clearing a date leaves a subtask where it is. The "Next:" line on an undated task is the first dated subtask in your order.
- **Turning a task into a subtask:** drag a task by its handle and drop it on the middle of another task (the row shows "Add as subtask"). A popup asks first and says what carries over; Cancel or Escape changes nothing. If confirmed, it becomes a subtask keeping its due date and priority, its own subtasks follow it (subtasks are one level deep), and its note is appended to the other task's note. Undo in the toast restores it. Dropping near a row's top or bottom edge still just reorders. The "Add as subtask" label floats over the row rather than sitting in it, so a long task name never wraps and grows the row while you're hovering (which would move its middle under the pointer). In the list they appear under the task with checkboxes; the progress pill (for example 1/3) folds them away and back, remembered per device. They're stored on the task row, so they sync with it.
- **Colours:** Settings, Colors lets you pick Match device, Light or Dark, and a colour for Work, Home, App, Daily tasks, Status, High priority, Due soon, Due today, Overdue and Needs sorting. Changes preview immediately and are kept on all devices once saved (leaving Settings without saving discards them). The header band uses your exact colour with black or white text, whichever reads better; where a colour is used as text it is nudged darker (light theme) or lighter (dark theme) just enough to reach 4.5:1 contrast. The last colours are cached on each device so the app opens in them straight away. Logic: `web/js/core/colors.js` (pure) and `web/js/theme.js`.
- **Start dates:** a task can have an optional start date, the day it joins your Tasks list. On the Calendar tab the add form has a Starts field filled with the selected day (blank for today or earlier), so tasks added there appear on your list on that day; Due stays optional and separate. Until then the task is only on the Calendar (on its start day), and the Tasks page notes "N tasks start later" with a link to the Calendar. From its start day it behaves like any other task. Set, change or clear it in the task editor; clearing it puts the task on your list now.
- **Calendar:** a toggle on the Calendar picks "Due date only" (a task appears on its due date) or "Every day until due" (it appears on each day from the day it was added through its due date; an overdue open task keeps appearing through today). A task with no due date of its own comes along every day until it's checked off: it's always on today in both modes (and in "Every day until due" on each day since it was added). Once work hours end (or on a day off), the next work day previews tomorrow's list: it also shows every unfinished task with no due date and every carried-over task. Friday evening and weekends preview Monday. The selected day's list uses the same lists and order as the Tasks page, and can be dragged the same way. The choice is saved with your settings.

## Test plan

### Automated
- `npm test`: 75 unit tests for the desktop window width matching the page width and the shell wiring every always-on-top toggle, several timers at once (alongside, stopping chosen ones, overlapping time), the App list (its section after Work and Home, carry-over like Home), time tracking (subtask timers kept apart from their task's, midnight and daylight-saving splits, switching and resuming timers, corrections, adding time, typing durations, Monday weeks, stopping at the end of work hours incl. extensions and days off, stable ids when two devices split the same timer), time entries in the offline outbox, statuses (cleaning, subtasks, kept when nested, suggestions led by your own list, the dropdown's matches-then-everything grouping, the status list setting), daily tasks (their section, done-for-today, work-days-only, fresh subtasks, their Calendar days, staying out of reminders, their colour), extending the work day (button timing, automatic switch, repeated and custom extensions, the reopen question, Home on top at the end of work hours with Extend day putting Work back), the offline outbox (combining, cancelling, replaying, which errors retry), the service worker covering every app file and the page loading nothing from other sites, colour contrast and theme settings, turning a task into subtasks, subtask placement by date with your order winning afterwards, carry-over (work vs home timing, weekends, subtasks, ordering, drag groups), the next-subtask-due lookup, subtasks (including their due dates and importance in reminders and the calendar), work-hour modes, weekends, both calendar modes, due status and the reminder window, the due-soon list, placement by due date and priority (including no due date), manual-order keys, list order, Granola owner formats, notes, checkboxes, due phrases, aliases, and import de-duplication.
- `tests/e2e/offline.py` (22 checks, including the Offline status sitting level with the work-hours line and the header height staying fixed): a real service worker on localhost; the desktop goes offline, reloads, adds, checks off, renames, adds a subtask, adds and deletes a task and changes settings; closes and reopens offline; the phone edits the same task meanwhile; then it reconnects. It checks that nothing reaches Supabase while offline, the queue survives reopening, both devices' edits are kept, and nothing is duplicated.
- `tests/e2e/run.py`: a real browser with a desktop page (with a stand-in for the Windows shell) and a phone page sharing one fake backend, clock pinned to Monday 07:30, 10:00 and 17:30 Central. It checks 339 behaviours, including: optional due dates, far-off tasks listed immediately, due badges, the Windows notification on every open (and never from adding a task, restoring the window or a new day), the Shown/Hidden-on-open option (saved, applied on next open on desktop and phone, Show still works, notification unaffected), the banner staying hidden through minimize/restore and a new day until Show or a reopen, the reminder setting, overdue display, drag reorder, phone sync, Granola import, subtasks (rapid entry, checking off, folding, rename, remove, drag reorder, phone sync, the all-done prompt, subtask due dates and High in the list, banner, phone and calendar), unsaved Settings surviving a sync update, dragging a task onto another (hover highlight, the popup, Cancel, Escape, Add, Undo), the header keeping its height while a change syncs (and a quick sync showing no message), dragging a task into the first spot right below the carried-over ones (both drop points, and it stays after reopening), carry-over across Monday work hours, Monday evening and Tuesday morning (pinned on top, most overdue first, home vs work timing, no dragging above it, re-dating and checking off end it), subtask due date when adding, subtask ordering (dates placing subtasks, dragging a later-dated and an undated subtask above dated ones and it staying, other edits not moving anything, checked-off to the bottom, unchecking slotting back by date, phone order), the Next line on undated tasks, colours (live preview, discard, save, phone sync, readable text for pale or bright picks, forced dark theme, reset), no sideways scrolling in the narrow window, the App list (no section until it has tasks, App in the add form with the Daily toggle hidden, its section after Work and Home, no timers on App tasks or their subtasks, no Repeats in the editor, subtasks, reordering by dropping on the top edge of a long-named task with the row keeping its size, moving a daily task with a running timer to App, App in "Which list?", Calendar with its own dot, not offered for logging time, colour), the pinned header and tabs (still at the top when scrolled to the bottom, a focused field not hidden under them, tabs usable while scrolled, on every tab), "By task" staying open through a refresh, several timers (▶ starts at once when nothing runs; otherwise the popup lists running timers ticked to stop, unticking starts alongside, both clocks count, header +1, listing and stopping one or all from the header, a task's ■ stops only its timer, Cancel), time tracking (subtask timers: their own buttons and times, the task's time untouched, switching between a task and its subtasks, checking a subtask off stops it, Time tab lines under their task, totals including them, correcting a subtask's time, week totals; start, live clock on the task and in the header, starting another stops the first, resuming adds on, checking off stops it, the Time tab's days, totals and week total, correcting a time, adding time, totals by task, earlier weeks, stopping at the end of work hours, stopped at 5:00 PM even when the app was closed overnight, a timer started after hours keeps running, stopping from the header), statuses (Status toggles: no box until on, names full width until then, box beside the name and focused when on, off removes the status, subtask toggles fitting on one line; set while adding, the add form box hiding again, nothing shown when blank, the box always in the editor and right of the name on the same line for tasks and subtasks, no sideways scrolling on the phone, pill to the right of and level with the name, tapping it to edit, long ones shortened without sideways scrolling, subtask statuses, phone sync, clearing, colour; the status list: not dropping open when the box appears, the whole list on a tap, typing filtering on top with the divider and the whole list underneath, nothing matching, arrows and Enter, tapping one, the down arrow reopening, Escape keeping what was typed; Settings, Statuses: the standard list, saving a tidied de-duplicated list, Status boxes then offering it, the reset button), daily tasks (no section until one exists, adding with the Daily toggle, Work and Home sections above the normal tasks, checking off for today, progress, not in Done today, dragging, no dropping into another task, subtasks, Repeats in the editor both ways, phone, on the Calendar (today with progress and check-off, other days unchecked and disabled with fresh subtasks, a single dot, work-days-only on Saturday, not before they were added), colour, unchecked the next day, work-days-only on Saturday), extending the work day (button near the end, default and custom amounts, Work kept on top, the button returning, the reopen popup's two choices, the automatic switch, the settings and a longer button window, pushing the end out after the switch to Home on this device and from the other one, both popup choices, a later end replacing an earlier switch, the popup's ×, Cancel link and Escape undoing a mistaken time while keeping it in the form, the Reset lists button clearing a switch or an extension and saving unsaved hours first), start dates (Calendar fills Starts, saved with or without Due, shown on the start day, off the Tasks list until then with a note and link, clearing it in the editor, joining the list on the day), calendar scheduling, both calendar modes and the calendar list matching the Tasks order, and after-hours ordering with no due date changed. Setup instructions are at the top of the file.

- `tests/trello.test.js` (unit): pasted card links (and what isn't one), filling a task from a card (your note kept, no repeats), the day's time for a task plus its subtasks (other days, corrections and a running timer) and how it reads, the Copy for Claude prompt (whole-hour rounding, one row per card per day on its date, subtasks as the comment, Trello's card name, a card task finished on an earlier day once looked up, what's left out, a task's time sent to a chosen card or split between random active cards the same way each time, the choices kept in settings), the Edge Function's active-cards call (board and lists matched loosely, closed cards and other lists left out, missing lists named), and the Edge Function's Trello call against a fake (keys in a header, plain error messages).
- `tests/skylight.test.js` (unit) and `tests/e2e/skylight.py` (browser, 77 checks): the Skylight reader against a fake Skylight API (login, profiles by name, chores, repeating chores, lists, error messages) and the Import page button (tasks in Home as High, no duplicates on a second pull, errors shown plainly, the Skylight label). Check-offs: the "mark done" request for one occurrence (never a whole repeating series), one sign-in for several, refusals per chore, the device queue (latest change wins, kept until sent, retried, sent on start), check then Undo sending one change, list items and normal tasks sending nothing, a chore checked off in Skylight being checked off on the next pull without being sent back, a chore un-checked in Skylight reopening its task (but never a check-off that didn't reach Skylight, or a list item), and the red box when Skylight refuses. Notes: the chore's note under the From Skylight line, updated when it changes in Skylight, filled in on older imports, renames and note edits sent to Skylight (without the From Skylight line), Skylight's later changes coming back, a waiting DayTask edit winning, and repeating chores edited as a whole series.

### Manual (about 15 minutes, with real Supabase)
1. Desktop: add three work tasks and one home task; drag to reorder; restart the shell and confirm the order and window position held.
2. Toggle Keep on top in the header; click another app and confirm DayTask stays above it; Ctrl+Shift+T toggles it back, and so does Always on top in the tray icon's right-click menu (its check mark follows). Drag the window wider: it stops a little past the list's width.
3. Phone: confirm the same lists in the same order. Check off a task; it should move to Done today on the desktop within a couple of seconds. Undo it from the toast.
4. Calendar: pick a date next week and add a task; it shows under that day and also in Tasks. Switch to "Every day until due" and check it appears on each day from today to its due date, in the same order as the Tasks page; switch back to "Due date only" and it appears only on its due date. Reopen the app on the phone and confirm the choice stuck.
5. Carry-over: add a work task and a home task both due today. Set work end to two minutes from now; once it passes, the work task moves to the top marked "Carried over" and the home task doesn't. The next day both are on top. Move one's due date to later in the week and check the other off; both leave the top.
6. Time: press ▶ on a task, wait a minute, then press ▶ on another: a popup lists the running timer ticked to stop. Confirm and the first stops; or untick it and both run (the header shows +1). Go back to the first: its time adds on. Open the Time tab: today lists both with their times; tap one and type 1:30 to correct it; use + Add time on yesterday. Leave a timer running past your work end: it stops at the end time. Press ▶ on a subtask: its own time counts, and its task's time doesn't change; on the Time tab it's listed under its task.
7. Status: in the add form turn on Status, type "Waiting on parts" and add the task: a pill appears to the right of its name. Open a task: no Status box until you press the Status button beside the name; then the box appears there with a × after it. Press × to empty the box, and × again to remove it and get the Status button back. On a subtask, the × does the same, and Delete removes the subtask (Undo brings it back). Tap the pill to change it; clear it and it disappears. Do the same for a subtask.
8. Daily: turn on Daily in the add form and add a work task and a home task. Each appears in a Daily section at the top of its list. Check one off: it stays, crossed off, and the count goes up. Tomorrow it's unchecked again. On Saturday the work one (work days only) is gone and the home one is there. Change its colour in Settings, Colors.
9. Extend day: set work end to 20 minutes from now. When the Extend day button appears, press it with the default; the header shows the new end and Work stays on top past the old end. Close and reopen the app: the popup asks to keep working or switch to Home; try both on separate reopens. Another day, leave the button alone and check Home goes on top when it disappears.
10. Settings: set work end to two minutes from now. After it passes, the band turns green, home is on top, and the work list is below it in your order, with every due date unchanged.
11. Give a task a due date two days out with the reminder set to 3: it shows "Due in 2 days" and the banner lists it. Hide the banner, minimize DayTask and restore it: the banner stays hidden and no notification appears. Press Show to bring it back. Close and reopen the desktop app: the banner is open again and the Windows notification appears once.
12. Subtasks: open a task, add three subtasks with Enter, give one a due date of tomorrow and turn on High priority, close it, check another off from the list and watch the phone update. The dated one shows "High" and "Due tomorrow" under the task, appears in the due-soon banner as "in <task name>", and its task shows on tomorrow in the calendar. They start folded (only the High / due-soon one shows); the 1/3 pill shows them all. Check the rest and use "Mark task done" in the prompt.
13. Give a task three subtasks with no dates, then date the last one: it jumps to the top. Give another the same date. Drag a later-dated one, or an undated one, above the others: it stays there. Check one off: it drops to the bottom; uncheck it and it slots back in by its date.
14. Drag one task onto the middle of another: the row says "Add as subtask" and a popup asks first. Cancel, then do it again and confirm; check it appears as a subtask with its due date and priority, then use Undo. On the phone, try the same with your finger.
15. Colours: in Settings pick a very light Work colour and a bright High colour; the header updates as you pick. Leave Settings without saving and it reverts; pick again and Save. The phone switches within a few seconds and High labels are still easy to read. Try Dark, then Reset all colors and Match device.
16. Copy enhanced notes from a real Granola meeting (desktop and phone), paste into Import. Confirm your items are added with the meeting context, others are offered with Add anyway, and a second paste adds nothing. Note any owner format it missed and add it to `parser.js` with a test.
17. Offline: with the app open on the phone, turn on airplane mode. The header says Offline. Add a task, check one off, edit another, then close the app completely and reopen it (still in airplane mode): it opens with those changes and a count of changes saved on the device. Edit something else on the desktop meanwhile. Turn airplane mode off: the count goes to Syncing then disappears, and the desktop shows the phone's changes with its own edit intact.

## Known limitations and next steps

- No recurring tasks.
- Subtasks are one level deep. Editing the same task's subtasks on two devices at the same moment keeps whichever save lands last.
- Phone reminders appear only when you open the app. Notifications on a closed phone would need Web Push (a scheduled Supabase function plus a service worker), which is possible on the free tiers but not built yet.
- If the desktop app stays open for days, it won't notify again until it's reopened (the due labels on tasks still update).
- Pasting notes on the Import tab only creates tasks; it doesn't save the notes on the Notes tab.
- Meeting notes aren't kept on the device: the Notes tab needs a connection.
- New meeting notes are fetched only while the desktop app is running (a scheduled Supabase function could do it with the PC off).
- Granola's free plan only shares the last 30 days, so older meetings can't be brought in; from the first sync on, DayTask keeps every note it has saved.
- The MCP sync was checked against live Granola responses (sign-in, search, the meeting format), but the full desktop sync hasn't run end to end against your account yet.
