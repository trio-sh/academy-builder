# Meetings, phase 2: verification record (14 Dec 2026)

Run on the throwaway database and in real browsers (fake camera and microphone) against the live project.

- Unit and component tests: 733 pass (42 files), including the email function (18), the meeting screens' logic, scheduling and calendar files, connection quality and the call's own bookkeeping.
- Database tests: meetings 20, meetings phase 2 22, meetings email and size 6, site media 7, site content 14: all pass. Each new rule was broken on purpose and its test was seen to fail (15 + 5 breaks in the database tests, 8 + 4 + 2 + 3 in the call's bookkeeping, 7 in the email function).
- Browser tests (meeting-tests): 14 pass, three full runs in a row at the end; the rejoin and interaction tests 10 runs in a row with no failure after two real faults were found and fixed (a stale channel list replacing a live connection; both sides offering at once, which a browser cannot always recover from; candidates arriving before the offer they belong to).
- Type check, vocabulary lock, forbidden-identifier ratchet (1931, baseline 1936), build: pass.
- Live: migrations 20270261 and 20270262 applied (records beside this file); rollback for 20270262 rehearsed (apply, roll back, apply again); `send-email` deployed, no sign-in 401, public key 401 or 403.
- Not verified: the relay path (the build machine cannot reach the relay service); sending a real email (the mailbox login was refused by the mail server).
