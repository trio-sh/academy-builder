# Meetings, phase 3: verification record (14 Dec 2026)

- Unit and component tests: 753 pass (44 files): captions rules and restarts (11), notes function (9), plus all earlier meeting tests.
- Database tests on the throwaway database: transcripts 14, meetings 20, phase 2 22, email 6, all pass. Ten rules were broken on purpose in the transcript migration (mentor consent, admission, opt-out, host-only, rate limit, who can read, speaker name, direct writes, ended meetings, deleting notes) and each break was caught. Rollback rehearsed (apply, roll back, apply again).
- Notes function: eight breaks (host check, fake closing mark, minimum length, time limit between notes, HTML in the result, size cap, the rule against obeying the transcript, line breaks in a line) each caught.
- Browser tests (meeting-tests): 16 pass, three full runs in a row. They use a stand-in for the browser's speech recogniser (a build machine cannot reach the real one) and the real AI service for the notes. One failure of the older leave test (the screen waited for the connection to close before answering) was fixed by answering at once, then three runs in a row passed; one phase 3 browser check was broken on purpose (listening while muted) and failed as it should.
- Type check, vocabulary lock, forbidden-identifier ratchet (1931 against 1936), build: pass.
- Live: migration 20270263 applied (record beside this file); `meeting-notes` deployed: no sign-in 401, public key 401, guest 404, host got real notes, second request within two minutes 429.
- Not verified: the browser's real speech recognition (it needs Chrome with the internet); a mentor and candidate meeting in a browser (covered in the database tests and unit tests; no assigned test pair exists on the live project); recording is not built.
