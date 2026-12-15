# Board members without administrator rights, verification (15 Dec 2026)

## What changed
Migration `20270267000000_board_members.sql` (applied live, record in `board-members-apply.json`; rollback `rollback_board_members.sql`, rehearsed on the throwaway database: table and functions removed, migration re-applied):
- table `board_members` (no policy, no grants: read and written only through functions); `is_board()`, `am_i_board()`; admin-only `board_member_add(email)`, `board_member_remove(user)`, `board_member_list()`; `board_roster()` for names in the forum.
- `meeting_invitable('board')` and `meeting_create` allow board meetings for the board; `admin_employer` and guest links remain administrator-only.
- Board forum read policies and `board_forum_post` / `board_forum_delete` use `is_board()`.
Front end: `/board-members` (administrators), Board forum open to the board, "Board meeting" offered to board members, link to the forum from Meetings.

## Tests
- Database (`src/test/db/board-members.db.test.ts`, 9 tests) plus all other meeting database tests with the new migration applied: 111 pass. Deliberate breaks, 5 tried, 4 caught (is_board true for all; add without admin check; forum readable by all; removal not taking the seat). The one not caught (the explicit board check inside `meeting_create`) is shadowed by the invitee check that runs first; it is defence in depth.
- Unit: 815 pass (kindsFor with the board flag).
- Browser (`e2e/meetings-board.spec.ts`): an administrator adds a candidate account through the screen (an unknown address is refused with a reason); the candidate then opens the forum and starts a board meeting but is not offered employer or guest meetings and cannot open the administrator screen or add anyone; an employer not on the board is refused; removal closes the forum again. With the forum guard removed the test fails. The test account is taken off the board at the end of every run.
- Live checks: six functions present; ordinary users cannot read the table; anonymous callers cannot add anyone.
