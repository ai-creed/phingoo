# Auto-runs and workspace known limits

Reviewed on 27 December 2026 at `d53b9ef9`; the one case fixed after that review (an edit lost after a jump to a floating supervisor, F27, fixed in `dfe45f01`) was removed on 28 December. This note collects the remaining cases from the
[auto-runs board](design-specs/2026-12-25-auto-runs-board-design.md) review, including older workspace problems.

## Where work can be lost

- **Startup and Start clean.** If the active repository cannot reopen, or you choose **Start clean**, the next save can
  retain only the active workspace. The other workspaces and their saved sessions disappear from the state file. If the
  active folder is gone and its symlink now points to another saved repository, the active workspace itself can disappear.
- **An open worktree disappears during refresh.** Even a temporary absence can end the session, stop its terminals and
  discard its note, title, tabs and unsaved editor text. This can also happen after `git worktree move`, or after a
  repaired worktree is renamed back and Git still lists the other path. An unopened session can lose its saved state
  when Git stops listing the old path.
- **A linked worktree was the workspace root.** If that folder moves, adding the main folder while the linked one is
  missing can end the linked session on refresh. Add the moved worktree at its new location instead.
- **Unsaved files.** Creating a worktree, switching by voice or removing a workspace or worktree can close the editor
  without asking. Text typed during a save can lose its unsaved marker when that save finishes. Check the file before
  leaving the editor. If you choose **Save** in the unsaved changes dialog, wait for it to finish. Choosing **Cancel**
  or **Discard** while that write is running, typing more and opening a second prompt can let the first write answer
  the new prompt and discard the newer text.
- **Quitting with unsaved edits.** The main process can close the window after five seconds if the renderer
  has not answered the quit request, even when the question is still on screen. Save your changes before quitting.
- **Review comments.** Workspaces that reuse a path can show each other's comments. A removal that fails after deleting
  the worktree folder can leave its comments behind. Edits to existing comments stay in memory with no indicator in
  other files. Reloading or quitting drops them, as can moving a worktree and reusing its old ID. If you cancel an
  edit and start another while Save is pending, Enter may do nothing until the first reply.
- **New comments.** Starting another draft on the same line can empty the first without asking. Inserting text in
  the middle of a draft can move the caret to the end. Text typed while the draft is being saved can disappear
  when the save finishes.
- **Changing sessions.** Voice commands can change the session under a confirmation dialog, including one that
  discards changes. A session note can switch targets when you select another row or use a shortcut.

## Moves, symlinks and repository copies

- When adding a moved repository would close a dirty editor, Phingoo keeps the editor open and shows a banner.
  The file cannot be saved there until Git lists the worktree again. A worktree outside `.worktrees/` may need manual
  repair. Keep a separate copy of the edit before closing the app. A bare repository has no main folder to fall back to.
- If you quit before a linked worktree finishes moving, or before Git can list it after an add, its note can remain
  in the state file under its old path with no row to open it. The saved root alone cannot identify the previous folder.
- A worktree pruned and recreated at the same path between refreshes can inherit the previous session. If a missing
  folder is still absent on restart, its unopened session can keep waiting even after Git drops the entry.
- **Repository copies can share an ID.** Opening a folder can initialize its repository ID and run Git's worktree
  repair. A refresh can now do this too if a symlink points elsewhere. Repair in a copy with a `.worktrees/` folder
  can redirect linked worktrees from the original. A new worktree can also be created in the copy. Check which
  repository the link resolves to before opening it.
- A renamed repository without a readable ID can refuse worktree creation until refresh. If a linked root is missing,
  creation can succeed but the following refresh can fail. Check the worktree list before trying again. A broken
  symlink to a linked worktree can also cause a saved workspace to reopen at its main folder.
- After a move, agents and the agent catalog may still use the old path. Path-based tools can reject requests, and
  workflow cards and signals can disappear until the reported path matches again.

## Terminals and the Runs tab

- A floating shell can survive a window reload without a pane. **Go to** explains why it cannot focus that shell and
  keeps the current selection. If the only target exits before the click, the window with the button shows the error.
- **Go to** asks you to close a menu or dialog in the main window before trying again. The message disappears
  after four seconds and can be easy to miss from detached Insights. A successful jump closes the session note.
- A jump cancels a pending code lookup or commit preview. Request it again if needed. A slow save can still show
  a conflict dialog over the target terminal.
- In tests with delayed responses, a terminal requested with **⌘T** before a jump could take focus when it started,
  and a marked row could move focus to Insights when the reply arrived. A pane selected by shortcut while its shell
  starts can also take focus from a floating shell.
- A click in detached Insights can go unanswered if the main window has crashed, has just loaded and is still
  starting up. Removing a workspace while the jump waits can also leave the button press without a message.
- Workspace removal normally counts live terminals even in unopened sessions. If listing fails, terminals without a
  pane can remain running until quit. After a move, the worktree removal dialog can miss a shell known only by its old
  path. A shell that exits while the dialog is open can stay on the list. Removing a locked worktree can stop terminals
  before Git refuses the removal.
- A preset still starting when a workspace is removed and added again can run in the replacement session. A failed
  terminal rebind during restore can leave a pane showing **restarting**. Both cases were reproduced with a simulated
  terminal backend.

## Older display and test issues

- **Rename** from a row menu can open the field without putting the keyboard there. Closing **New session** with
  Escape can also leave the keyboard without a target.
- A workspace row in detached Insights can be missing until the next 30-second poll if the workspace index arrives
  late. The dashboard tests have also shown intermittent failures.
- Bright white terminal output can be difficult to read in the light theme, including in the peek. On ordinary
  sidebar rows the attention signal can have low contrast and can pulse when reduced motion is off.
- Interrupting the unit suite can leave its temporary folder behind.
