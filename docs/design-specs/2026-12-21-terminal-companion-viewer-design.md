# Terminal companion viewer — design

Status: approved 2026-12-21

**Prototype (approved 2026-12-21):** `docs/design-specs/2026-12-21-terminal-companion-viewer-prototype.html`.
Approved settings: second terminal **tabs**, viewer elevation **raised + dim terminal**. The prototype is the
visual reference for layout, chrome, states and icons. Where this document and the prototype disagree, this
document wins; the known differences are listed under "Where the prototype differs".

Rows marked **my call** in the decision log were chosen by the spec author, not the user. The user can
overturn any of them.

## Goal and why

Today a file or a diff opens in a sheet (`ReviewExpandedPortal`) that covers every terminal. Two things the
user does daily break on that:

1. **Copying values into a file.** The agent prints values and names a file. Opening the file hides the
   values, and reaching the file takes ⌘P plus a clipboard slot that the values also need.
2. **Walking a diff against the agent's claims.** The claims are in the terminal and the diff hides the
   terminal.

The review flow also wastes width: side-by-side diff is the only layout, and the file tree or commit list is
always open.

The goal is to make the viewer a companion to the active terminal. The user reads the terminal and the file
side by side, and gets from a path the agent printed to the file with one ⌘-click.

## Non-goals

- Comparing several worktrees, or showing more than one file at a time.
- A general editor. The inline editor and its dirty and save rules stay as they are.
- Changing the terminal layout presets, the layout dialog or the stored slot arrangement.
- Links for `http` URLs, or for paths outside the worktree.
- A cross-file comments overview (removed earlier and stays removed).
- A new "recent files" list. The prototype shows one in Files mode as a stand-in only.

## Behavior

### Current state → target

| Area | Current (master) | Target |
| --- | --- | --- |
| Viewer container | `position: fixed` sheet over the whole main column, slides up | In-flow pane on the right of the main column, beside the active terminal |
| Terminals while viewing | All covered; auto-focus suppressed | Active terminal visible, readable and typeable at the left; others folded into tabs |
| Open/closed state | `reviewOpen` in `App.tsx`; closes on worktree switch | Per session, persisted; restored on switch and on restart |
| Diff layout | `renderSideBySide: true` hardcoded (`DiffViewer`, `CommitDiffStack`) | Unified in split; side-by-side only in Full |
| File tree / commit list | Always-on rail | Hidden by default; filename dropdown and step buttons; rail pinned on demand |
| Path in terminal output | Plain text | Verified paths open on ⌘-click |
| Elevation | Sheet with a black `box-shadow` | Raised panel; terminal dims while focus is in the viewer |
| Bottom REVIEW bar | Always visible | Hidden while the viewer is open |

### 1. Split layout

- The main column's work area holds, left to right: the terminal area, a divider, the viewer.
- The viewer opens at 50% of the work area. The divider drags between 30% and 70% viewer width, and a
  double-click resets it to 50%. The ratio is one app-wide persisted setting.
- The split snaps into place. Width is never animated, so the active terminal gets one resize when the viewer
  opens and one when it closes.
- Everything that opens review today opens the split instead: ⌘J, the `N changed` chip, the REVIEW bar's
  button, picking a file in the ⌘P overlay, code-nav jumps, and comment jumps. ⌘J also closes it.
- **Full.** A Full toggle in the viewer header makes the viewer cover the whole work area, as the sheet does
  today. It overlays the terminal area; the terminals keep their split size underneath and are not resized.
  Toggling again returns to the split.
- **Narrow windows.** Below a minimum work-area width the viewer is shown in Full and the Full toggle is
  disabled. This is derived from the current width on every resize and is not written to the session's Full
  field. The threshold is left to the builder.
- Esc closes the viewer only when the key event comes from inside it (today's rule). Esc in a terminal is
  never intercepted. When focus is in the viewer and it is in Full, Esc first returns to the split.
- One new shortcut moves focus between the active terminal and the viewer.

### 2. Terminals while the viewer is open

- Only the session's active terminal slot is shown. The active slot is the one that last had focus
  (`activeProcessSessionId`).
- A tab strip replaces the slot header. It has one tab per slot that holds a process, running or exited, in
  slot order, each with its provider badge, label and attention status. Empty slots get no tab. Clicking a
  tab makes that slot active and focuses it.
- The strip keeps the active terminal's refit, restart and close buttons from today's slot header, with
  their confirmations. Promote is not shown.
- If there is no valid active slot (none set, or the active terminal is closed while the viewer is open),
  the first slot that holds a process becomes active. If no slot holds a process, the left side shows the
  empty-slot launcher.
- The viewer never changes `terminalLayoutId` or `slotProcessIds`. The single-pane presentation is derived
  from "viewer open and not Full". Closing the viewer shows the stored layout again, unchanged.
- A hidden slot is rendered with `visible={false}`, so it keeps receiving output, is not fitted and gets no
  PTY resize. It fits once when its tab is selected.
- Terminal auto-focus is no longer suppressed while the viewer is open in split. It stays suppressed in Full.
- Floating shells are unaffected.

### 3. Viewer chrome

Two header rows, then the body. See the prototype for exact layout.

- **Row 1:** mode tabs Files / Changes (with changed count) / Commits, each with an icon; in Changes, the
  `x/y viewed` count; a Tree (or List, in Commits) toggle; the Full toggle; Close.
- **Row 2:** previous and next buttons; the subject picker (current file path or commit); a position counter
  such as `2/5`; then per mode: Unified / Side by side and Viewed in Changes, Edit in Files.
- **Subject picker.**
  - Changes: a dropdown of changed files with status letter and viewed mark.
  - Commits: a dropdown of commits (short hash and subject).
  - Files: clicking the path opens the existing ⌘P files overlay.
  - The dropdown stays inside the viewer, has a maximum height (about 14 rows) with inner scroll, keeps its
    caption pinned, opens scrolled to the current row, and ends long rows with an ellipsis.
  - In the header, a path truncates from the front so the filename stays visible. A commit truncates at the
    end so the hash stays visible.
- **Stepping.** The previous and next buttons step through the current mode's list.
  - Changes: changed files, wrapping around, as `stepFile` in `ReviewArea.tsx` does today. ⌘. and ⌘, do the
    same.
  - Commits: the buttons step newer (previous) and older (next) through the commit list and stop at each
    end; the button at an end is disabled. The list is the one `readCommitHistory` returns today (the
    branch's commits plus up to 50 from the target branch, in one call). There is no paging.
  - Files: there is no ordered list today (`stepFile` is a no-op in Files). The step buttons and the
    position counter are hidden in Files. *(my call)*
  - In Commits, ⌘. and ⌘, step commits, the same as the buttons. Today they step the files inside the
    selected commit; that shortcut is removed. Files inside a commit are reached by scrolling the stacked
    diff or from the pinned rail.
  - ⌘. and ⌘, fire only when the viewer is open and the target does not own typing. They gain `allowXterm`,
    like ⌘J and ⌘P, so they work while focus is in a terminal. *(my call)*
- **Rail.** The file tree, changed-file list and commit list (`ReviewRail` content) are hidden by default.
  The Tree / List toggle pins the rail as a left column inside the viewer. The pinned state is one app-wide
  persisted setting.
- **Diff layout.** Unified is the default and the only layout in split. Choosing Side by side switches the
  viewer to Full. Leaving Full returns the diff to Unified.
- **Markdown** opens in preview with an "Edit source" button, as today.
- **States:** loading, file not found (with "Search files" and "Close"), no changes in the worktree, and no
  changes in the selected file. File-not-found shows when the subject is missing at open time, for example a
  restored session whose file was deleted. Wording follows the prototype, except that the base is named the
  way the app names it today, not "master".
- **Unsaved edits.** Every change of subject (a ⌘-click, a mode tab, stepping, the picker, a session switch)
  goes through the existing inline-editor dirty gate (`runInlineEditorDirtyGate`). Cancel keeps the current
  subject.
- **Diff layout state** is held in memory only. Entering Full with the Full toggle keeps Unified.
- The bottom REVIEW bar is hidden while the viewer is open.

### 4. Elevation

- The viewer's header rows use `--secondary`, its body uses `--popover`, and its left edge is a 1px solid
  line in `--muted-foreground`.
- The viewer casts a shadow to the left only, onto the terminal area. Its top, bottom and right edges stay
  flush with the terminal area, and the work area clips the shadow so it cannot reach the chip bar.
- The shadow colour is a new token in `tokens.css`, declared once per theme: black at 60% for dark, warm and
  tui; the foreground colour at 22% for light. This is a deliberate, user-approved exception to the
  no-shadow rule, limited to this one edge.
- **Dim.** Exactly while keyboard focus is inside the viewer (`:focus-within`), the terminal area is covered by a `--background`
  overlay at 45% opacity that ignores pointer events. It clears when focus goes anywhere else. The change
  takes 120ms, and is instant under `prefers-reduced-motion: reduce`. There is no dim in Full.

### 5. Per-session viewer state

- Two fields are added to `WorktreeSession` and to its persisted schema in
  `shared/models/persisted-workspace-state.ts`: whether the viewer is open, and whether it is in Full. Both
  default to false.
- Switching sessions shows the target session's viewer state. Restarting the app restores it.
- Only the active session mounts its viewer.
- The mode, selected file, selected commit and scroll reveal behavior already on the session are unchanged.

### 6. Terminal path links

- One xterm link provider is registered per slot terminal in `terminal-registry.ts`. The worktree's
  `workspaceId` and `worktreeId` reach the provider at attach. Floating shells get no links in this work.
- For the hovered line, the provider collects candidates: repo-relative paths, `./` paths, `a/` and `b/`
  git prefixes, absolute paths, bare filenames, and any of these followed by `:line` or `:line:column`.
  Soft-wrapped rows are joined using xterm's wrap flag before matching. The position suffix is stripped
  before the candidate is sent.
- Relative paths resolve against the worktree root, never the shell's current directory.
- The candidates for a line go to the main process in one typed IPC call carrying `workspaceId`,
  `worktreeId` and the candidate strings. Main resolves the worktree path server-side, rejects anything that
  resolves outside the worktree, and returns a map from each accepted candidate to its worktree-relative
  path. A candidate is accepted when:
  - it is a path to a file that exists in the worktree, tracked, untracked or gitignored; or
  - it is a path git status lists as deleted; or
  - it is a bare filename and exactly one tracked or untracked (not gitignored) file has that name.
- Only accepted candidates become links.
  - Hover without ⌘ (Ctrl on other platforms): a faint underline and a "⌘-click to open" hint.
  - Hover with the modifier held: link colour and pointer cursor.
  - Plain click: unchanged terminal behavior.
  - Modifier-click: open.
- Opening needs a new route. Today `NavRouter` only dispatches `session/selectFileAtLocation`, which forces
  Files mode. The terminal route does this instead, and pushes no nav history:
  - A file with changes, or a deleted file, opens in Changes. With a line, it reveals the hunk that holds
    that line on the new-file side, or the nearest hunk if none holds it. Without a line, the first hunk.
  - A file without changes opens in Files, at the line if one was given.
- If the viewer is closed, the click opens the split. If it is open, the click swaps the subject and the
  terminal is not resized. Focus stays in the terminal.
- The path last opened from a terminal stays highlighted in that terminal's output while it is the viewer's
  subject, where xterm decorations allow it. This is optional; drop it if it costs more than a small change.

### Icons

Tabs and viewer controls use `<Icon>`. Seven glyphs are added to the registry in
`src/components/ui/icon.tsx`, all present in the bundled Symbols Nerd Font:

| Name (suggested) | Glyph | Used for |
| --- | --- | --- |
| `diff` | oct-diff U+F440 | Changes tab |
| `git-commit` | oct-git_commit U+F417 | Commits tab |
| `file-tree` | md-file_tree U+F0645 | Tree toggle |
| `list` | fa-list U+F03A | List toggle, Unified |
| `expand` | fa-expand U+F065 | Full |
| `columns` | oct-columns U+F4B4 | Split, "Open beside terminal" |
| `table-columns` | fa-table_columns U+F0DB | Side by side |

### Where the prototype differs

- Files mode shows a "recent files" dropdown, step buttons and a counter. The app opens the ⌘P overlay from
  the path and shows no step buttons or counter in Files.
- Editing drops unsaved text silently. The app uses the dirty gate.
- The dim follows pointer hover as well as focus. The app follows focus only.
- `.` and `,` step without a modifier. The app uses the existing ⌘. and ⌘,.
- The terminal is fake text; path highlighting and the input line are stand-ins.

### Slices

Each slice is shippable alone, in this order.

1. **Split layout:** sections 1, 2, 4 and 5.
2. **Viewer chrome:** section 3 and the icons.
3. **Terminal path links:** section 6.

### Spikes to run first

1. **Agent redraw (before slice 1).** With Claude and with Codex mid-conversation, open and close the viewer
   ten times and inspect scrollback. Record the result, with screenshots, in this document and report it to
   the user. If lines are duplicated, lost or left mis-wrapped, stop and wait for the user's decision.
2. **Links under mouse reporting (before slice 3).** Confirm xterm delivers link hover and modifier-click
   while a TUI has mouse tracking on (Codex does). If it does not, report it; links then work only where
   mouse tracking is off, and the spec is amended.

## Decision log

| # | Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | How terminal and viewer share the main column | A side split; B stacked top/bottom; C viewer as a terminal-grid slot. Rejected: fast toggle key, floating mini-terminal, second window, narrow dock beside the full grid | A | Agent prose, diffs and Markdown are all tall content; the user already found side-by-side diff too wide |
| 2 | Terminals while viewing | Only the active one; the whole grid | Only the active one, typeable; re-layout and redraw accepted | User works with two terminals and one active at a time |
| 3 | Where the other terminals go | Tabs; stacked | Tabs | User's choice after trying both in the prototype |
| 4 | Tree and commit list | Always on; hidden with dropdown, step buttons and a pin | Hidden by default | User rarely uses them and they cost width |
| 5 | Path link gesture | A ⌘-click; B plain click. Rejected: double-click, right-click menu, hover button | A | A stray click would cost a terminal resize; matches other terminals |
| 6 | Viewer state across sessions | A close on switch; B per session; C one global viewer | B | The session is the unit of focus and already stores mode and selection |
| 7 | Elevation | Flat; black shadow; inset float; light halo; raised; raised + dim terminal | Raised + dim terminal, top and bottom edges aligned | Black shadow is invisible on dark themes; halo felt odd; references lift with a lighter surface and by dimming what is underneath |
| 8 | Stepping in Commits | Buttons disabled in Commits; buttons step commits | Step commits, with the file shortcuts | User wants a fast path through commits without the dropdown |
| 8a | Keys that step commits | A ⌘. and ⌘, step commits; B keep them on files in the commit and add a new pair; C buttons only | A | Buttons and keys do the same thing in every mode; a commit's files are already one scrollable stack |
| 9 | Dropdown size | Grow with content; capped with inner scroll | Capped, scrolls inside | Commit lists are long |
| 10 | Tab icons | Text only; icons | Icons on Files / Changes / Commits | User's request |
| 11 | Link verification (my call) | Verify in main at hover time. Rejected: pattern-only links (false underlines, no bare filenames); renderer-cached file list (stale for new files) | Verify in main | No dead links, sees files created seconds ago, keeps path resolution out of the renderer |
| 12 | Stored layout (my call) | Derive the one-pane view; switch the session to a real one-slot layout | Derive it | Rewriting persisted layout loses the second shell's slot |
| 13 | Width change (my call) | Snap; animate | Snap | An animated width resizes the PTY every frame |
| 14 | Viewer side and size (my call) | Right or left; fixed or draggable | Right, draggable 30–70%, default 50%, ratio app-wide | Claim is read first, evidence second; one divider position everywhere |
| 15 | Diff layout (my call) | Unified everywhere; side-by-side allowed in split; side-by-side only in Full | Only in Full | Side-by-side does not fit a half-width pane |
| 16 | Full mode (my call) | Drop it; keep it as an overlay; keep it and resize terminals | Keep, as an overlay without resizing | Deep review still needs width; avoids extra terminal resizes |
| 17 | REVIEW bar while open (my call) | Keep; hide | Hide | Its content is in the viewer header |
| 18 | Focus after ⌘-click (my call) | Terminal; viewer | Terminal | The user is usually mid-conversation with the agent |
| 19 | Dim trigger and strength (my call) | Pointer; keyboard focus. Strength as in the prototype | Focus, 45% | Pointer hover flickers; the user approved the prototype's strength |
| 20 | Commit stepping at the ends (my call) | Wrap; stop | Stop | Jumping from newest to oldest by accident is disorienting |
| 21 | Files-mode picker (my call) | New recent-files list; open the ⌘P overlay | Open ⌘P | Avoids a new feature the user did not ask for |
| 22 | Rail pinned state (my call) | Per session; app-wide | App-wide | It is a preference about the tool, not about a session |
| 23 | Restore on restart (my call) | Memory-only; persisted | Persisted | Matches `reviewMode`, which is already persisted |
| 25 | Files-mode stepping (my call) | Define a list to step; hide the buttons | Hide | No ordered list exists today, and defining one is the recent-files feature under another name |
| 26 | Step shortcuts from a focused terminal (my call) | Viewer focus only; also from a terminal | Also from a terminal | Focus stays in the terminal after a ⌘-click, so the fast path must work there |
| 27 | What a verified link may point at (my call) | Existing files only; also git-deleted paths; ignored files or not | Existing files including ignored, plus git-deleted; bare names exclude ignored files | `.env.local` must link; `node_modules` would make every bare name ambiguous |
| 28 | Tab strip controls (my call) | Tabs only; keep refit, restart and close | Keep them, drop promote | A terminal must be restartable without closing the viewer; promote changes the stored layout |
| 24 | Out of scope for links (my call) | Include `http` links and outside-worktree paths; leave out | Leave out | Not needed for either use case; outside-worktree paths cross the IPC trust boundary |

## Acceptance criteria

Split layout (slice 1)

1. With two terminals running, pressing ⌘J shows the viewer on the right and exactly one terminal on the
   left, with a tab strip listing both terminals and their status.
2. With the viewer open, typing in the visible terminal reaches its PTY, and its output keeps updating.
3. Clicking the other tab shows that terminal with its full earlier output and makes it the active slot.
4. Closing the viewer shows the session's stored layout again; `terminalLayoutId` and `slotProcessIds` are
   byte-for-byte what they were before opening.
5. Opening the viewer sends exactly one PTY resize to the active terminal and none to hidden terminals;
   closing sends exactly one.
6. For a plain shell with known output, opening and closing the viewer ten times leaves the buffer's
   logical lines (wrapped rows joined) unchanged.
7. Dragging the divider changes the ratio within 30–70%; double-click resets to 50%; the ratio survives an
   app restart and is the same in every session.
8. Session A has the viewer open and session B closed: switching A → B → A shows closed, then open with the
   same mode and subject. The same holds after an app restart.
9. Full covers the terminal area without sending a PTY resize; toggling back returns to the split.
10. Below the minimum width the viewer opens in Full.
11. Esc pressed in a terminal does not close the viewer. Esc pressed in the viewer closes it (from Full, it
    first returns to split).
12. With focus in the viewer the terminal area is dimmed; moving focus to a terminal clears it. With
    reduced motion the change is instant.
13. The viewer's top and bottom edges align with the terminal area's in all four themes, and no shadow is
    drawn above, below or to the right of it.
14. The bottom REVIEW bar is hidden while the viewer is open and visible when it is closed.

Viewer chrome (slice 2)

15. In split, a diff renders unified. Choosing Side by side switches to Full; leaving Full shows unified.
16. The rail is hidden on first open. The Tree / List toggle pins it, and the pinned state survives restart.
17. In Changes, the picker lists every changed file with status and viewed mark; choosing one shows its diff.
18. In Commits, the next and previous buttons, and ⌘. and ⌘,, change the selected commit without opening the dropdown;
    previous is disabled on the newest commit and next on the oldest commit in the list. In Files the step
    buttons and counter are absent.
19. With more commits than fit, the dropdown height is capped, it scrolls inside, and it opens with the
    current commit in view. No row extends past the dropdown's edge.
20. Inline comment threads can be read and authored on a unified diff.
21. The mode tabs show their icons in all four themes.
22. Loading, not-found, clean-worktree and unchanged-file states render as in the prototype.

Terminal path links (slice 3)

23. A line containing an existing repo-relative path shows a link on hover; a line containing only
    path-shaped prose (`and/or`) shows none.
24. ⌘-click on a changed file's path opens Changes on that file; on an unchanged file's path, Files on that
    file; with `:58`, at line 58.
25. A plain click on a link does not open anything.
26. A file created after the terminal printed its path still links.
27. A bare filename links only when it is unique in the worktree.
28. A path git status lists as deleted links and opens its diff. A candidate that resolves outside the worktree (`../../etc/hosts`, an absolute path elsewhere) is never
    returned by the IPC call.
29. With the viewer already open, ⌘-click on another path changes the subject without a PTY resize, and
    focus stays in the terminal.

All slices

30. Every new surface passes the conformance checklist in
    `.claude/skills/phingoo-ux-design/references/design-language.md` in dark, light, warm and tui, with the
    edge shadow as the single recorded exception.
31. The e2e suite covers criteria 1, 4, 8, 15, 18 and 24.

## Verification

- Write failing tests first for each criterion that a unit or e2e test can express.
- Unit tests go under `tests/unit/review/`, `tests/unit/terminals/`, `tests/unit/files/` and
  `tests/unit/app/` to mirror the source. E2e tests extend the existing suite.
- Before calling a slice done, read `.github/workflows/` and run exactly the checks the PR gate runs. That
  includes `pnpm lint`, which runs `scripts/ci/check-css-architecture.mjs`.
- Run the app and check each slice by hand in all four themes, replaying both use cases in "Goal and why".
- Run the two spikes and record their results here.

## Left to the builder

- The minimum work-area width below which the viewer opens in Full.
- The key for the new terminal ↔ viewer focus shortcut, chosen against `shortcut-registry.ts`.
- Where the two app-wide settings live (split ratio, rail pinned), following the existing settings service.
- Names for the new session fields, the new token and the new IPC channel.
- Whether the tab strip is a new component or a mode of the existing slot header.
- How to join a path that an agent hard-wrapped across rows. A heuristic that keeps a join only when the
  result verifies is acceptable; missing some is acceptable.
- The pinned rail's width. Today the live width is the unpersisted `reviewRailWidth`
  (`src/app/hooks/use-pane-resizers.ts`); the persisted per-session `reviewSidebarWidth` is not read by any
  UI. Keeping `reviewRailWidth` and persisting it beside the rail-pinned setting is the suggested route.
- The shape of the hover-time IPC beyond what section 6 fixes: batching, and how long a line's result is
  cached. Results must not outlive the hover long enough to break criterion 26.
- CSS placement, following `docs/shared/styling-architecture.md`: review rules in
  `src/styles/modules/review.css`, terminal tab rules in `src/styles/modules/terminals.css`, the token in
  `src/styles/tokens.css`.
