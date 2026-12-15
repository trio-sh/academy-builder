# Meetings: quick polls (verification, 15 Dec 2026)

## Applied live
- Migration `20270275000000_meetings_polls.sql` (record `meetings-polls-apply.json`; rollback `rollback_meetings_polls.sql`, rehearsed on the throwaway database: run twice, everything gone, migration re-applied and tests green again). Live checks after applying: 8 poll functions; row security on; the guest role can read `meeting_polls` and vote, cannot call start/close/voters; no role can read the ballots; anonymous callers cannot read or vote; the helper key function is not callable; the end-of-meeting trigger exists; the table is in the realtime publication.
- `meeting-notes` (v9) and `meeting-wrapup` (v9) redeployed (polls section; shared notes file identical in both).

## Tests (real numbers)
- Database `src/test/db/meetings-polls.db.test.ts`: 18 tests (host only, words and limits, one open at a time and 30 per meeting, defaults by kind, vote and change, several choices, closed/ended/stranger/waiting/removed refused, 20 submissions, guests, policy roles, who can read what, named poll host view, anonymous poll hides who chose what and drops its secret on close, ending closes, readable after the meeting, cascade delete). All meeting and board database files: 140 pass (the migration was added to their lists; the exact-list realtime test now checks the tables it knows and that the member list is absent, because other features add tables to the feed).
- Unit and component: `npm test` 876 pass (54 files), including `meetingPolls.test.ts` (percentages, reading rows, form checks, notes section, both note makers) and `meetingPollsPanel.test.tsx` (panel, host side, bar, live hook for accounts and guests).
- Browser `e2e/meetings-polls.spec.ts`, 3 tests, live project, test accounts: administrator and employer (poll appears live, vote, change, live counts on both screens, named poll shows the host names and the employer none, one open at a time, close is final, anonymous several-choice poll, ending closes it, results on the ended page, polls section in the real notes, deleting the meeting removes the polls, a non-member sees nothing); a guest with no account on a phone sized screen (anonymous by default, live counts in the guest's own feed); a real guest pass at the database's door.
- tsc (root config), vocabulary lock, forbidden-identifier ratchet (no increase) and build pass.

## Deliberate breaks (each caught, then restored)
Database (14): vote without the let-in check; start without host check; anonymous key not hashed; voters list for anonymous polls; secret kept on close; no vote limit; guest not in the read policy; closed poll accepts votes; no end-of-meeting trigger; no cascade; ballots readable; removed people read after end; duplicate options. (One attempted break was a no-op and was discarded; the end-trigger break first failed to load and was redone.)
Unit (11): no largest remainder; notes drop polls; no text cleaning in notes; either handler drops polls; host buttons shown to all; bar shown with panel open; extra table bound in the feed; radio instead of checkbox; form check skipped; notes copies differ. Browser: the live feed switched off, the guest test fails.

## Not tested
- Notes section for a meeting with the transcript off or fewer than 5 spoken lines: the wrap-up does not make notes then, so polls are on the meeting page only (still readable), not in notes.
- An anonymous poll's own vote is not shown after it closes (the secret is gone on purpose).
- Real screen reader behaviour; only roles, labels and focus are checked. Phone width checked for the guest poll card only, not a full-layout audit.
- Emailing the notes to a real inbox (test addresses are never mailed).
- A person with a database administrator login could still see ballots of a named poll (and of an open anonymous poll with the secret); the controls are for every app role.
