# Meetings: background blur, verification (15 Dec 2026)

No database, edge function or secret changed; nothing was applied to the live project. Client code and vendored files only.

## What was built
- `src/lib/meeting/blur.ts`: the effect (segmenter loaded from our own site, camera frames in, person kept sharp, background blurred, new track out; the real camera track is never stopped).
- `src/components/meeting/useBackgroundBlur.ts`, `PreJoin.tsx` (box + strength), `MeetingRoom.tsx` (button, strength, slow note, B key).
- `public/vendor/mediapipe/` (vision bundle, wasm, `selfie_segmenter.tflite`, LICENSE, NOTICE, README): Apache-2.0, vendored on purpose (no new npm dependency).
- Test fixture `e2e/fixtures/person.jpg` (public-domain NASA portrait) used only as the fake camera picture.

## Tests (all automated)
- Unit (`src/test/meetingBlur.test.ts`): 8 tests. Mutation run: 9 of 10 deliberate breaks caught; the survivor is an equivalent mutant. Whole unit suite: 815 passed.
- Browser (`e2e/blur-meeting.spec.ts`, project `blur-tests`): model files served from our own site; before the call the background detail drops by more than half while the face stays sharp, light is gentler than strong, and the choice is remembered across a reload; in a call the other person receives the blurred picture, the plain one again when it is off, the B key works, and a camera that is off stays off. 3 tests pass (8 passed with setup).
- Test the test: with the blur radius forced to zero, the two picture tests fail (2 failed); code restored afterwards.
- Regression: the full meeting browser suite is run after this change (result recorded in the pull request).

## Test-writing issues found and fixed (not product bugs)
The in-call test first used an open (guest-link) meeting, which accounts cannot enter through `/meet/`; then the default waiting room held the second person; then a label match also hit the "Camera off (V)" button. Each was fixed in the test.

## Not tested here
Real-world performance on low-end phones and Safari; relay (TURN) paths. The effect is off by default.
