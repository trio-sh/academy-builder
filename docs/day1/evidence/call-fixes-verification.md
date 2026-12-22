# Meetings: fixes after the first real call (verification, 22 Dec 2026)

## Cause found
- The first real meetings (16 Dec) never emailed their minutes. This project's functions hold the new key styles; the end-of-meeting job sent `Authorization: Bearer <secret key>` with `apikey: <publishable key>` and the gateway answered `401 "Conflicting API keys"`. The old job read any failed call as "no attendees" and marked the meeting done. Live proof: `meetings.wrapup_error` = `send-email answered 401: Conflicting API keys`.
- After the fix the 16 Dec meeting was re-queued: the next scheduled run emailed both attendees (`app_email_log`: two `meeting_summary` rows, status `sent`), wrap-up `done`, no error.
- A direct delivery check from the live function reached a real Gmail inbox ("delivery check B", sender the 3rd Academy address).

## Applied live
- `20270276000000_call_fixes.sql` (record `call-fixes-apply.json`, rollback `rollback_call_fixes.sql`) and `20270277000000_guest_minutes_email.sql` (record `call-fixes-guest-email-apply.json`, rollback `rollback_guest_minutes_email.sql`); both rollbacks rehearsed on the throwaway database (removed, re-applied, tests green).
- Functions: `send-email` v10 (verify_jwt off; it checks the caller itself: server key by exact constant-time match, people by their sign-in), `meeting-wrapup` v11, `meeting-notes` v10. Live smoke: no sign-in 401; forged server token 403; publishable key 403; server key with an unknown kind 400.

## Live end-to-end run (22 Dec 2026, test meeting, then deleted)
Administrator created a meeting with guests; invited an outside Gmail address by address; the personal-invitation email was sent (`meeting_guest_invite`, `sent`, 22:16 UTC); the link joined the guest straight in (admitted, no waiting room); 8 transcript lines were added; the meeting was ended; the scheduled job made the notes and emailed them (`meeting_summary`, `sent`, 22:20 UTC, wrap-up `done`, no error). The meeting and its attendance rows were removed.

## Tests (real numbers)
- Database: `meetings-call-fixes.db.test.ts` 13 tests; all meeting and board database files 163 pass.
- Unit and component: `npm test` 1035 pass (61 files), including `meetingWrapup`, `meetingNotes`, `sendEmail` (33) and `meetingInvites` (11).
- Browser `e2e/meetings-call-fixes.spec.ts`, 4 tests on the live project with test accounts: an address with no account becomes a guest; ending asks first and a meeting can be reopened; the administrator sets, re-reads and resets the outline; the guest page shows the optional email box. Meetings are ended and deleted, the outline is restored.
- tsc, vocabulary lock, forbidden-identifier ratchet (no increase) and build pass.

## Deliberate breaks (each caught, then restored)
Wrap-up handler (5), notes outline (5), database (6: reopen window, invite host check, `.test` filter, guest address only-if-empty, reserved headings, reopen host check), unit (2: outline copy differs from the server's, address lower-casing), browser (1: ending without asking; the first version of this test did not catch it and was strengthened).

## Not tested
- Real browsers on a phone for the new screens (only roles and visibility checked).
- Reading the two emails of the live run below in the inbox: the mail tool was no longer connected, so delivery is shown by the server log (both `sent`), not by reading the message. The earlier delivery check was read in the inbox.
