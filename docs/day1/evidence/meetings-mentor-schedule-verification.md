# Mentor "Schedule a session" button, verification (15 Dec 2026)

No database, function or secret changed; nothing applied to the live project. Client code only.

## Built
`src/components/meeting/ScheduleSessionButton.tsx`, placed in the header of the mentor's candidate page (`MentorDashboard` MenteeDetail), switched off unless the assignment is active. It calls the existing `meeting_create('mentor_candidate', ...)` with the candidate chosen, host the mentor, waiting room off, optional repeat, and sends the invitation email through the existing `send-email` function when the box is ticked.

## Tests
- Component (`src/test/meetingScheduleButton.test.tsx`, 7 tests, real form with a stand-in database client): disabled states, needs a date, refuses a past time without calling the database, exact call made (kind, invitee, times, length, repeat), weekly series of four a week apart, no email when cleared, plain-words reason on refusal, start now. 5 deliberate breaks tried, 5 caught.
- Database (`src/test/db/meetings-mentor-schedule.db.test.ts`, 3 tests): the exact call works for the mentor of an active assignment (single and weekly series; mentor hosts, candidate invited, times kept, waiting room off); refused for a pending assignment, another mentor's candidate, an employer or another mentor; one to one. A deliberate break (pending assignments accepted) is caught. All meeting and board database tests: 114 pass.
- Unit suite 822 pass; tsc, vocabulary lock, forbidden-identifier ratchet and build clean.

## Not tested
The button on the real mentor page in a browser: the test mentor and candidate accounts have no mentor or candidate profile and cannot be paired without writing to live data, and the only active pairs belong to real people, whom tests must not use. A temporary profile row created while checking this was removed straight away. Once a real mentor uses it, the first scheduled session is the end to end check.
