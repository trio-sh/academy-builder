# Meetings, phase F: attendance record, moving and cancelling, board notified (verification, 15 Dec 2026)

## Applied live
- Migration `20270268000000_meetings_attendance_and_reschedule.sql` (record in `meetings-attendance-apply.json`; rollback `rollback_meetings_attendance_and_reschedule.sql`). Live checks: five functions present; no one can read `meeting_attendance` directly; anonymous callers cannot ping; guests can ping but cannot call the report.
- Functions redeployed with sign-in required: `send-email` (v9, new kinds `meeting_updated`, `meeting_cancelled`), `meeting-notes` (v8) and `meeting-wrapup` (v8) (attendance section from the record; shared notes file identical in both).

## Tests
- Database (`src/test/db/meetings-attendance.db.test.ts`, 7 tests) and all meeting and board database tests: 118 pass. Six deliberate breaks (no let-in check; no 75 second cap; report open to all; cancel after the meeting was held; move into the past; time away counted) all caught (one needed a tighter assertion first).
- Unit: 831 pass, including the notes (system-written section, fallback for old meetings, names cannot break the layout), emails (time changed, cancelled, calendar file version and METHOD:CANCEL, host only, escaped, rate limited), presence hook (5), report and spreadsheet (4, formula-safe cells).
- Browser (`e2e/meetings-attendance.spec.ts`, 2 tests, live project, test accounts): the board is ticked by default; two people in a room are recorded with minutes; the administrator's report shows them and the spreadsheet has the same facts; a board member who is not an administrator cannot open the report; the host changes a meeting's time (past time refused) and cancels another (ended, marked cancelled, no notes); only the host can. The extended transcript test checks that the real notes now start with "In attendance" with both people and minutes. With the presence reporting switched off the attendance test fails.
- tsc, vocabulary lock, forbidden-identifier ratchet and build clean.

## Not tested
The "time changed" and "cancelled" emails reaching a real inbox (the test accounts have addresses that are never mailed; their words, calendar files and rules are tested as plain code, and the invitation email path is the one proven live on 14 Dec). A guest closing the tab: the last signal stands in for leaving (up to about 30 seconds early).
