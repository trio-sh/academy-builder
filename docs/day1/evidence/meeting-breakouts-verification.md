# Meetings: breakout rooms, verification (15 Dec 2026)

## Applied live
Migration `20270272000000_meeting_breakouts.sql` (record `meeting-breakouts-apply.json`; rollback `rollback_meeting_breakouts.sql`, rehearsed on the throwaway database: tables and functions removed, migration re-applied). Live checks: five functions, both tables in the realtime publication, no direct insert for signed-in people, guests may choose a room but not open one.

## Built
Database: `meeting_breakouts` (one row per meeting), `meeting_breakout_assignments`; functions `meeting_breakout_start / move / choose / close / expire`. Client: the call connects a person only to people in the same room (`session.ts`, `logic.ts`); `useBreakouts` (live state; the time limit reported when it passes); `BreakoutControls` (host panel and everyone's banner); a host button in the room controls.

## Tests
- Database (`src/test/db/meetings-breakouts.db.test.ts`, 10 tests): host-only open/move/close; validation (2 to 10 rooms, names, minutes, people must be in the meeting, rooms must exist); reopening starts a new round; who can read (people let in, accounts and guests; not a waiting person or outsider); no direct writes; choosing (only if allowed, not after the time is up, not when closed); closing resets everyone; expiry by anyone in the meeting only after the time; guest permissions; deletion with the meeting. 8 deliberate breaks, all caught (one first needed its anchor corrected). All meeting and board database files: 132 pass.
- Unit: 861 pass. `meetingBreakouts.test.ts` (12: split, shuffle, room, roster, time, presence parsing, and the call with a pretend channel: connects only within a room, moves, returns, ignores signals from another room; 6 breaks, all caught) and `meetingBreakoutControls.test.tsx` (11; 5 breaks, one first survived because an assertion was too loose and was tightened, then caught).
- Browser (`e2e/meetings-breakouts.spec.ts`, 3 tests, live project, test accounts): with three people, those in different rooms are connected to nobody, two in the same room are connected and see each other, the host moves a person and joins a room, closing brings everyone back; people choose a room and a one minute limit closes the rooms by itself; a guest with no account sees the rooms live and chooses one. With the room-joining step removed the isolation test fails. Full meeting suite and the gates (tsc, vocabulary lock, forbidden-identifier ratchet, build) are recorded in the pull request.
- One existing database test pinned the exact list of tables sent through realtime; it now checks that the expected tables are in it and that the member list, guest links and attendance are not.

## Found on the way (not a product bug)
Several sessions ran browser tests on one fixed port and reused whatever server was already there, so a test run could land on another copy of the app. `playwright.config.ts` now takes `PW_PORT`.

## Not tested
Rooms of many people at once (rooms up to the meeting's limit of twelve people were not exercised; the browser tests use up to three); a phone browser; a person on a poor network moving between rooms.
