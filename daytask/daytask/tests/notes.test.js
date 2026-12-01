import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMcpMeetings, granolaNoteToRow, latestGranolaUpdate, normalizeNoteCategories, categoryFromFolders, planGranolaSave,
  filterNotes, categoryCounts, groupNotesByMonth, localParts, groupNotesByDay, attendeesLine, reorderCategories, moveCategory,
} from '../web/js/integrations/granola/notes.js';
import { renderMarkdown, renderInline } from '../web/js/core/markdown.js';

// Shape from Granola's API reference (GET /v1/notes/{note_id}).
const apiNote = (over = {}) => ({
  id: 'not_1d3tmYTlCICgjy',
  object: 'note',
  title: 'Onan AGS sync',
  owner: { name: 'Derrick', email: 'd@example.com' },
  created_at: '2026-11-02T15:00:00Z',
  updated_at: '2026-11-02T16:10:00Z',
  deleted_at: null,
  web_url: 'https://notes.granola.ai/d/abc',
  calendar_event: { event_title: 'AGS weekly', scheduled_start_time: '2026-11-02T14:30:00Z', scheduled_end_time: '2026-11-02T15:00:00Z' },
  attachments: [],
  attendees: [{ name: 'Marcus', email: 'm@example.com' }, { name: null, email: 'x@example.com' }, { name: null, email: null }],
  folder_membership: [{ id: 'fol_1', object: 'folder', name: 'Onan', parent_folder_id: null, space_id: null }],
  summary_text: 'plain',
  summary_markdown: '### Summary\n- Talked',
  private_notes_text: null,
  private_notes_markdown: 'my scribbles',
  transcript: null,
  ...over,
});

test('a Granola API note maps to the stored fields', () => {
  const r = granolaNoteToRow(apiNote());
  assert.deepEqual(r, {
    granolaId: 'not_1d3tmYTlCICgjy',
    title: 'Onan AGS sync',
    meetingAt: '2026-11-02T14:30:00Z', // the calendar start, not when the note was made
    attendees: [{ name: 'Marcus', email: 'm@example.com' }, { name: null, email: 'x@example.com' }],
    summary: '### Summary\n- Talked',
    privateNotes: 'my scribbles',
    webUrl: 'https://notes.granola.ai/d/abc',
    granolaFolders: ['Onan'],
    granolaUpdatedAt: '2026-11-02T16:10:00Z',
  });
});

test('missing pieces fall back sensibly', () => {
  const r = granolaNoteToRow(apiNote({ title: null, calendar_event: null, summary_markdown: null, private_notes_markdown: null, web_url: 'javascript:alert(1)', attendees: null, folder_membership: null }));
  assert.equal(r.title, 'Untitled meeting');
  assert.equal(r.meetingAt, '2026-11-02T15:00:00Z');
  assert.equal(r.summary, 'plain');
  assert.equal(r.privateNotes, '');
  assert.equal(r.webUrl, null, 'only https links are kept');
  assert.deepEqual(r.attendees, []);
  assert.deepEqual(r.granolaFolders, []);
  assert.equal(granolaNoteToRow(apiNote({ title: null })).title, 'AGS weekly');
});

test('sync resumes after the newest update DayTask has, removed notes included', () => {
  assert.equal(latestGranolaUpdate([]), null);
  assert.equal(latestGranolaUpdate([
    { granolaUpdatedAt: '2026-11-01T10:00:00Z' },
    { granolaUpdatedAt: '2026-11-03T10:00:00.000Z', deletedAt: '2026-11-04T00:00:00Z' },
    { granolaUpdatedAt: null },
  ]), '2026-11-03T10:00:00.000Z');
});

test('categories are tidied', () => {
  assert.deepEqual(normalizeNoteCategories(null), []);
  assert.deepEqual(normalizeNoteCategories([
    { id: 'a', name: '  Onan  ' }, { id: 'b', name: 'onan' }, { id: 'a', name: 'Other' }, { id: '', name: 'x' }, { id: 'c', name: '  ' }, { id: 'd', name: 'Customers' },
  ]), [{ id: 'a', name: 'Onan' }, { id: 'd', name: 'Customers' }]);
});

test('a Granola folder named like a category picks it', () => {
  const cats = [{ id: 'c1', name: 'Onan' }, { id: 'c2', name: 'Hiring' }];
  assert.equal(categoryFromFolders(['Misc', 'hiring'], cats), 'c2');
  assert.equal(categoryFromFolders(['Misc'], cats), null);
  assert.equal(categoryFromFolders(undefined, cats), null);
});

test('a batch inserts new notes, updates changed ones, leaves the rest alone', () => {
  const cats = [{ id: 'c1', name: 'Onan' }];
  const existing = [
    { id: 'u1', granolaId: 'not_same', granolaUpdatedAt: '2026-11-02T16:10:00Z', categoryId: 'mine' },
    { id: 'u2', granolaId: 'not_changed', granolaUpdatedAt: '2026-11-01T00:00:00Z', categoryId: 'mine', deletedAt: '2026-11-05T00:00:00Z' },
  ];
  let n = 0;
  const plan = planGranolaSave([
    apiNote({ id: 'not_same' }),
    apiNote({ id: 'not_changed' }),
    apiNote({ id: 'not_new' }),
    apiNote({ id: 'not_new' }),
    null,
  ], existing, cats, () => `new${++n}`);
  assert.deepEqual(plan.inserts.map((r) => [r.id, r.granolaId, r.categoryId]), [['new1', 'not_new', 'c1']]);
  assert.deepEqual(plan.updates.map((u) => u.id), ['u2']);
  assert.equal('categoryId' in plan.updates[0].patch, false, 'your category is never overwritten');
  assert.equal('deletedAt' in plan.updates[0].patch, false, 'a removed note stays removed');
  assert.equal('editedSummary' in plan.updates[0].patch, false, 'your edits survive a Granola update');
});

const notes = [
  { id: 'a', title: 'AGS weekly', meetingAt: '2026-11-02T14:30:00Z', attendees: [{ name: 'Marcus' }], categoryId: 'c1' },
  { id: 'b', title: 'Hiring loop', meetingAt: '2026-10-28T18:00:00Z', attendees: [], categoryId: null },
  { id: 'c', title: 'Old', meetingAt: '2026-11-20T18:00:00Z', attendees: [], categoryId: 'gone' },
  { id: 'd', title: 'Removed', meetingAt: '2026-11-21T18:00:00Z', attendees: [], deletedAt: '2026-11-22T00:00:00Z' },
];
const cats = [{ id: 'c1', name: 'Onan' }];

test('filtering by category, newest first, removed notes hidden', () => {
  assert.deepEqual(filterNotes(notes, { categories: cats }).map((n) => n.id), ['c', 'a', 'b']);
  assert.deepEqual(filterNotes(notes, { category: 'c1', categories: cats }).map((n) => n.id), ['a']);
  // a note whose category was deleted counts as uncategorised
  assert.deepEqual(filterNotes(notes, { category: 'none', categories: cats }).map((n) => n.id), ['c', 'b']);
  assert.deepEqual(categoryCounts(notes, cats), { all: 3, none: 2, c1: 1 });
});

test('search matches title, attendees and category name, or text found on the server', () => {
  assert.deepEqual(filterNotes(notes, { query: 'marcus', categories: cats }).map((n) => n.id), ['a']);
  assert.deepEqual(filterNotes(notes, { query: 'onan weekly', categories: cats }).map((n) => n.id), ['a']);
  assert.deepEqual(filterNotes(notes, { query: 'budget', categories: cats, textMatches: new Set(['b']) }).map((n) => n.id), ['b']);
});

test('notes are grouped by month in the chosen time zone', () => {
  const list = filterNotes(notes, { categories: cats });
  assert.deepEqual(groupNotesByMonth(list, 'America/New_York').map((g) => [g.label, g.notes.map((n) => n.id)]),
    [['November 2026', ['c', 'a']], ['October 2026', ['b']]]);
  // 2026-11-01T02:00Z is still October 31 in New York
  assert.equal(localParts('2026-11-01T02:00:00Z', 'America/New_York').ymd, '2026-10-31');
  assert.equal(groupNotesByMonth([{ id: 'x', meetingAt: null }], 'UTC')[0].label, 'No date');
});

test('markdown: headings, nested lists, inline formatting', () => {
  const html = renderMarkdown('# Title\n### Action Items\n- **Derrick**: send quote\n  - include *disclaimer*\n- Marcus: `build 42`\n\n1. one\n2. two\n\nPlain para\nsecond line');
  assert.equal(html,
    '<h2>Title</h2><h4>Action Items</h4>' +
    '<ul><li><strong>Derrick</strong>: send quote<ul><li>include <em>disclaimer</em></li></ul></li><li>Marcus: <code>build 42</code></li></ul>' +
    '<ol><li>one</li><li>two</li></ol>' +
    '<p>Plain para<br>second line</p>');
});

test('markdown: nothing in a note can add markup or script', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)>\n- [click](javascript:alert(1))\n- "quote" & <b>');
  assert.doesNotMatch(html, /<img|<b>|href="javascript/i);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /&quot;quote&quot; &amp; &lt;b&gt;/);
});

test('markdown: links, checkboxes, rules and quotes', () => {
  assert.equal(renderInline('see [doc](https://x.com/a?b=1&c=2) or https://y.com/p.'),
    'see <a href="https://x.com/a?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">doc</a> or ' +
    '<a href="https://y.com/p" target="_blank" rel="noopener noreferrer">https://y.com/p</a>.');
  assert.match(renderMarkdown('- [x] booked\n- [ ] call'), /md-box done.*☑.*booked.*md-box.*☐.*call/);
  assert.equal(renderMarkdown('above\n\n---\n\n> quoted'), '<p>above</p><hr><blockquote>quoted</blockquote>');
  assert.equal(renderInline('snake_case_name and 2*3*4'), 'snake_case_name and 2*3*4');
});

// Made-up sample in the shape Granola's MCP get_meetings returns (checked against a live response on 2026-12-01).
const MCP_SAMPLE = `<connected_user_email>me@example.com</connected_user_email>

The connected_user_email identifies the user you are answering for.

<meetings_data from="Nov 30, 2026" to="Nov 30, 2026" count="2">
<meeting id="not_5zflcvhzAbCdEf" title="Solar &amp; storage: aggregation options" meeting_at="2026-11-30T10:56:47-05:00" created_at="2026-11-30T10:56:47-05:00" updated_at="2026-11-30T11:59:57.881-05:00" url="https://notes.granola.ai/d/not_5zflcvhzAbCdEf">
<known_participants>
Derrick Gentile (note creator) (derrick@example.com)
Marcus O&apos;Neil (marcus@example.com)
</known_participants>
<folders />
<private_notes status="empty" />
<summary>
### Context

- Aggregation only makes sense when 2+ counters are present
  - Grey it out otherwise

### Decision

- Greyed out by default &lt;for now&gt;
</summary>
</meeting>

<meeting id="not_ljAbCdEfGhIjKl" title="Team leads meeting" meeting_at="2026-11-30T09:01:19-05:00" created_at="2026-11-30T09:01:19-05:00" updated_at="2026-11-30T10:05:54.180-05:00" url="https://notes.granola.ai/d/not_ljAbCdEfGhIjKl">
<known_participants>
Derrick Gentile (note creator) (derrick@example.com), Sam Lee (sam@example.com)
</known_participants>
<folders>
<folder id="fol_pyAbCdEfGhIjKl" title="Team Lead Meeting Notes" visibility="private" audience="only you" role="owner" />
</folders>
<private_notes>
- ask about **lead times**
</private_notes>
<summary>
### Summary
- Skills matrix reviewed
</summary>
</meeting>
</meetings_data>`;

test('Granola MCP meetings parse into the same shape as API notes', () => {
  const notes = parseMcpMeetings(MCP_SAMPLE);
  assert.equal(notes.length, 2);
  const [a, b] = notes.map(granolaNoteToRow);
  assert.deepEqual(a, {
    granolaId: 'not_5zflcvhzAbCdEf',
    title: 'Solar & storage: aggregation options',
    meetingAt: '2026-11-30T10:56:47-05:00',
    attendees: [{ name: 'Derrick Gentile', email: 'derrick@example.com' }, { name: "Marcus O'Neil", email: 'marcus@example.com' }],
    summary: '### Context\n\n- Aggregation only makes sense when 2+ counters are present\n  - Grey it out otherwise\n\n### Decision\n\n- Greyed out by default <for now>',
    privateNotes: '',
    webUrl: 'https://notes.granola.ai/d/not_5zflcvhzAbCdEf',
    granolaFolders: [],
    granolaUpdatedAt: '2026-11-30T11:59:57.881-05:00',
  });
  assert.deepEqual(b.attendees.map((x) => x.name), ['Derrick Gentile', 'Sam Lee']);
  assert.deepEqual(b.granolaFolders, ['Team Lead Meeting Notes']);
  assert.equal(b.privateNotes, '- ask about **lead times**');
  assert.deepEqual(parseMcpMeetings(''), []);
  assert.deepEqual(parseMcpMeetings('no meetings here'), []);
});

test('the newest MCP update is where the next sync resumes, whatever the offset', () => {
  const rows = parseMcpMeetings(MCP_SAMPLE).map(granolaNoteToRow);
  assert.equal(latestGranolaUpdate([...rows, { granolaUpdatedAt: '2026-11-30T16:00:00Z' }]), '2026-11-30T11:59:57.881-05:00');
});

test('your edits are shown instead of Granola text, and saving Granola text again clears the edit', async () => {
  const { shownSummary, editToStore } = await import('../web/js/integrations/granola/notes.js');
  assert.equal(shownSummary({ summary: 'granola', editedSummary: null }), 'granola');
  assert.equal(shownSummary({ summary: 'granola', editedSummary: 'mine' }), 'mine');
  assert.equal(shownSummary({ summary: 'granola', editedSummary: '' }), '', 'an emptied note stays empty');
  assert.equal(shownSummary(undefined), '');
  assert.equal(editToStore('- Derrick: Send quote\r\n\n', '- Send quote'), '- Derrick: Send quote');
  assert.equal(editToStore('- Send quote  \n', '- Send quote'), null);
});

test('categories reorder by drag (ids) or one place at a time', () => {
  const cats = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
  assert.deepEqual(reorderCategories(cats, ['c', 'a', 'b']).map((c) => c.id), ['c', 'a', 'b']);
  assert.deepEqual(reorderCategories(cats, ['b', 'zzz']).map((c) => c.id), ['b', 'a', 'c'], 'unknown ids ignored, missing ones kept');
  assert.deepEqual(moveCategory(cats, 'b', -1).map((c) => c.id), ['b', 'a', 'c']);
  assert.deepEqual(moveCategory(cats, 'b', 1).map((c) => c.id), ['a', 'c', 'b']);
  assert.equal(moveCategory(cats, 'a', -1), cats, 'already first');
  assert.equal(moveCategory(cats, 'c', 1), cats, 'already last');
  assert.equal(moveCategory(cats, 'nope', 1), cats);
  assert.deepEqual(cats.map((c) => c.id), ['a', 'b', 'c'], 'the original list is untouched');
  assert.deepEqual(normalizeNoteCategories(moveCategory(cats, 'c', -1)).map((c) => c.id), ['a', 'c', 'b'], 'the order survives saving');
});

test('notes group by the day they took place: Today, Yesterday, then the date', () => {
  const tz = 'America/New_York';
  const notes = [
    { id: 1, meetingAt: '2026-12-01T15:00:00Z' },
    { id: 2, meetingAt: '2026-12-01T13:00:00Z' },
    { id: 3, meetingAt: '2026-12-01T02:00:00Z' }, // Nov 30, 9 PM in New York
    { id: 4, meetingAt: '2026-11-25T18:00:00Z' },
    { id: 5, meetingAt: '2025-11-19T14:00:00Z' },
    { id: 6, meetingAt: null },
  ];
  const groups = groupNotesByDay(notes, tz, '2026-12-01');
  assert.deepEqual(groups.map((g) => g.label), ['Today', 'Yesterday', 'Wed, Nov 25', 'Wed, Nov 19, 2025', 'No date']);
  assert.deepEqual(groups[0].notes.map((n) => n.id), [1, 2]);
  assert.deepEqual(groups[1].notes.map((n) => n.id), [3]);
});

test('attendees line: a couple of names, then how many more', () => {
  assert.equal(attendeesLine([]), '');
  assert.equal(attendeesLine([{ name: 'Marcus' }]), 'Marcus');
  assert.equal(attendeesLine([{ name: 'Marcus' }, { email: 'p@example.com' }]), 'Marcus, p@example.com');
  assert.equal(attendeesLine([{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }]), 'A, B +2');
  assert.equal(attendeesLine([{}, null, { name: 'Z' }]), 'Z');
});
