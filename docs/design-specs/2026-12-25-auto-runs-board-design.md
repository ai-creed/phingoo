# Auto-runs board — Design

**Date:** 2026-12-25
**Status:** Design approved by the operator (2026-12-25) through an interactive prototype iterated in conversation. Not yet implemented. Calls marked **(my call)** were made by the author and were not chosen by the operator.
**Approved prototype:** `docs/design-specs/2026-12-25-auto-runs-board-prototype.html`. It is the visual reference for every view below. Where this document and the prototype disagree on layout, the prototype wins; where they disagree on behavior or data, this document wins.
**Depends on:** the ai-whisper spec `2026-12-25-auto-run-status-facts-design.md` (built and merged to ai-whisper master as `b1383f5b`, not yet released; the last release is 0.24.0). It defines every whisper command and field named here. This document calls it "the whisper spec".
**Canonical copy:** `~/.ai-pref-nsync/local-docs/phingoo/specs/2026-12-25-auto-runs-board-design.md`
**Repo mirror:** `docs/design-specs/2026-12-25-auto-runs-board-design.md`

---

## Goal and why

The operator runs several whisper auto-runs at once, each started by a supervising agent session in a different workspace. To learn how one is doing, the operator asks that session. In ten days the operator asked 17 times; 9 times the run had already stopped and nobody had said so. In Phingoo, an auto-run shows as a worktree row whose card reads "running" for a day, and clicking it opens an empty session.

This adds one place in Phingoo to see every auto-run across all workspaces: where it is, whether it is really moving, and whether it needs the operator. The operator looks when they choose and no longer has to ask.

## Non-goals

- Controlling a run from Phingoo: no resume, restart, park, stop or tell in these views. The operator jumps to the supervising session and acts there. Controls may come later, once the board has proved itself.
- A supervising agent inside the view that watches all runs. Later, and a separate design.
- Any change to whisper. Everything whisper must provide is in the whisper spec.
- Fixing or removing the existing workflow dialog (`WorkflowDetail`). It has never been visible because no stylesheet styles it. It still belongs to workflows that are not auto-runs, and is a separate bug.
- Operating-system notifications. Signals are in-app only.
- A history of ended runs. The overview and by-workspace tabs already cover the past.
- Comparing runs, or editing anything in a run's worktree.

## Anti-goals

- Showing stale or guessed data as current. When a read fails, the view says so and shows no rows.
- Reading any file of whisper's except the one session log path whisper publishes for each agent.
- A renderer that passes a filesystem path to the main process. The renderer names a run by its id and an agent by name; the main process resolves paths.

## Current state → target

| Area | Today | Target |
| --- | --- | --- |
| Insights tabs | overview, by workspace, memory | adds **runs**, with a count of runs that need the operator |
| Auto-run worktree row in the sidebar | looks like any session; card reads `running - plan-execution - round 1` | robot icon before the name; card reads phase and task count, then a health word with its age |
| Clicking that row | selects a session with no terminals | opens the run view while the worktree has no terminals |
| Clicking the workflow card of an auto-run | opens an invisible dialog | opens the run view |
| Knowing a run needs the operator | ask the supervising session | sidebar signal on the row and its workspace; "needs you" group on the board |
| Terminals spawned by the app | carry `PHINGOO_TERMINAL_SESSION_ID` | also carry `AI_WHISPER_ORIGIN` |
| `AGENTS.md` scope wording | one active worktree session at a time | adds read-only monitoring of auto-runs across workspaces |

## Behavior

### 1. Data from whisper

A new service in the main process reads auto-runs by running the whisper CLI through the resolved binary the whisper plugin already uses. It runs three commands and nothing else:

- `whisper auto-run list --json --live` for the board and the sidebar.
- `whisper auto-run show <runId> --json` when a run view opens, and again while it stays open.
- `whisper auto-run show <runId> --turn <turnId> [--before <cursor>] --limit 50 --json` when a turn is expanded and when "show earlier" is pressed.

Rules:

- The service is part of the whisper plugin: it runs only while that plugin is enabled and healthy.
- **Refresh.** The list is read every 10 seconds while a runs view is visible (overlay open on the runs tab, or the detached window showing it) and every 30 seconds otherwise, for the sidebar **(my call on both numbers)**. An open run view re-reads `show` every 10 seconds. No read starts while the previous one of the same kind is still running.
- **Older whisper.** whisper is too old when the engine version the plugin's probe reports is below the first version that ships the whisper spec (the first release after 0.24.0 **(my call)**), or when a successful `list` output has no `filter` object. The service then runs no reads, the runs tab shows the "needs a newer whisper" state (section 8), the sidebar keeps today's behavior, and the check is repeated when the plugin is re-probed. Any other failure is a failed read **(my call)**.
- **Provisional readings.** When whisper's database is busy it returns `phase`, `turn` and `quiet` as `null` and may report a wrong state for that one call. A run that had a phase in the previous reading and has none in this one keeps its previous reading, for at most two readings in a row **(my call)**.
- **State root.** One root, the app's, decides both what whisper reads and which session logs may be opened **(my call)**. The app resolves it as it does today (`PHINGOO_WHISPER_STATE_ROOT`, else `~/.ai-whisper`), and the workflow cards and the insights archive already read from it. The service sets `AI_WHISPER_STATE_ROOT` to that root in the environment of every command it runs, replacing any value the app inherited, so `list` and `show` cannot read another root. The root `whisper env` reports is not used.
  - The root whisper would use by itself in the app's environment is `AI_WHISPER_STATE_ROOT`, else `~/.ai-whisper`. When that is a different directory, with symbolic links resolved, the app's root still wins. Runs kept in the other root are not listed, and the footer names the root being read (section 3), so an empty board explains itself.
- **Which workspace a run belongs to.** The main process resolves symbolic links, then matches the run's `worktree` against every workspace's worktree paths, and failing that the run's `repoRoot` against every workspace's root and worktree paths. A run that matches none is "not a workspace" and is named by the last path segment of its `repoRoot` **(my call)**.
- **The built contract decides.** whisper's `docs/auto-run-json-contract.md` at ai-whisper `b1383f5b` is the exact shape of every command's output. Where this document and that file differ about what whisper prints, that file wins. The whisper stub used in tests is written from it. These rules follow from parts of it written after this document **(my calls)**:
  - `show <run>` without `--turn` exits 0 on a busy database, with `phases` and `history` as empty arrays. `phases` is never empty otherwise, so an empty `phases` is a failed refresh, handled as section 4 says for a `show` that fails. It is never drawn as "no phases".
  - `show --turn` exits 1 on a busy database with the message `The database is busy; try again.`. The service retries once after a second; if that also fails, the turn shows "can't read entries" with a retry button and the rest of the run view is untouched.
  - An agent's transcript that cannot be read gives the run's `lastEntryAt` as `null`, and also `quiet` when that agent holds the turn. The row then has no age. It reads as working when `quiet` is `null` or `false`, and stays quiet when `quiet` is `true`, which happens when only the other agent's transcript cannot be read (section 2). `entryCount` and `lastMessages` may then be short; nothing is shown for that.
  - Entries carry `actor` (`claude`, `codex`, `ai-whisper`, `supervisor`) and `kind` (`message`, `tool`, `event`, `block`). The timeline shows the actor on every entry and draws a `block` as a handoff or handback line.
  - whisper rejects a database or WAL of 2 GiB or more: `list` and `show` exit 1. That is a failed read like any other, and the error state shows whisper's message.
- **Failed read.** After a list read fails, the board shows the error state with no rows, and retries on its normal schedule and on the retry button. An open run view returns to the board in that state. The sidebar keeps its last marks for one more failed read, then removes them **(my call)**.
- The renderer receives typed data over IPC. IPC calls take a run id (validated against the pattern `ar_` + 14 digits + `_` + hex), an agent name from the run's own agents, a turn id and a cursor. They never take a path.

### 2. Health word

One word per run, derived from whisper's `state` and `quiet`, shown with an age. The age is the time since `lastEntryAt` for working, the time since the quiet start for quiet (below), and the time since `stateSince` for every other state. When the time is `null` or cannot be told, the age is left out. `quiet` alone picks between the two words of a `running` run: `true` reads as quiet, also when `lastEntryAt` is `null`; `false` and `null` read as working.

**The quiet start** is the later of the turn holder's newest activity and `turn.since`, as in whisper's contract. A run's `lastEntryAt` can be the other agent's, so it is never used as the holder's silence **(my call)**:

- From the newest `show`, when no refresh has failed since and its `run` has `quiet` true and the same `turn` (`agent` and `since`) as the list: the later of that agent's `lastEntryAt` in `agents` and `turn.since`. When that `lastEntryAt` is `null`, the start cannot be told.
- From the list alone, which is all the board and the sidebar have: `turn.since` when the run's `lastEntryAt` is not `null` and not later than it, because then the holder has done nothing since it got the turn. Otherwise the start cannot be told, and the row reads "quiet" with no age.

| whisper | Word | Colour token | Needs the operator | Sidebar signal |
| --- | --- | --- | --- | --- |
| `starting` | starting | `--muted-foreground` | no | none |
| `running`, `quiet` false | working | `--success` | no | none |
| `running`, `quiet` true | quiet | `--warning` | no | none |
| `limit_wait` | usage limit | `--info` | no | none |
| `parked` | parked for you | `--warning` | yes | action required |
| `halted` | halted | `--danger` | yes | action required |
| `stalled` | stalled | `--danger` | yes | action required |
| `pair_lost` | lost its agents | `--danger` | yes | action required |
| `setup_failed` | setup failed | `--danger` | yes | action required |
| `done` (worktree present) | finished | `--ready` | yes | ready |
| `canceled` (worktree present) | canceled | `--muted-foreground` | yes | none **(my call; not in the prototype)** |
| any other value | the raw value | `--warning` | yes | action required |

The last row follows whisper's contract: an unknown state needs attention and is never shown as running.

### 3. The runs tab

A fourth tab, **runs**, in the insights dashboard, in the overlay and in the detached window. The tab label carries the number of runs that need the operator when it is above zero. The time-range control of the other tabs is hidden on this tab.

- **Summary line:** "N runs in flight or waiting on you", then "M need you" or "none need you", then "K unwatched" when any live run has no supervisor.
- **Two groups:** "needs you" first, then "in flight". A group with no runs is not drawn. Within a group, newest first, as whisper returns them.
- **Columns:** status (health word and age); run (name, then workspace name, workflow type, and "not a workspace" when it belongs to none); where it is (the phase and its position, by the rule below; "not started" when `phase` is `null`; under it the `reason` when whisper gives one, on one line, cut with an ellipsis and shown in full on hover); whose turn (agent in its provider colour, or "no open turn"); watched by; running (elapsed time since `createdAt`).
- **Position in the phase.** The row, the run view's first fact and the sidebar card all follow this table, top row first. `current` is a label whisper took from the plan, such as `61`, `3b` or `2.1`. It is printed as given and never computed from `done`, compared or counted with.

  | whisper gives | Row and first fact | Sidebar card |
  | --- | --- | --- |
  | `progress` with a `current` | `task <current> of <total>` | `task <current>/<total>` |
  | `progress`, `current` null | `<done> of <total> tasks done` | `<done>/<total> done` |
  | no `progress`, a `round` | `round <round>` | `round <round>` |
  | neither | the phase alone | the phase alone |

  `progress` with a `total` of 0 counts as no `progress` **(my call)**.
- **Live and ended.** As in whisper's contract, a run is ended when its state is `done`, `canceled` or `setup_failed`, and live in every other state, unknown ones included.
- **Watched by.** For a live run: the supervisor's display name, or "nobody is watching" in the warning colour. For an ended run, which never has a supervisor: the display name of `startedBy` followed by "started it", in the muted colour, or a dash when `startedBy` is `null`. "Nobody is watching" is never said of an ended run. Only live runs count as unwatched **(my call)**.
- **Tab order and names:** overview, workspaces, runs, memory, as in the prototype. The existing "workspaces" tab keeps its name.
- **Row click, or Enter on a focused row:** opens that run's view.
- **Footer, left:** "N workflow runs completed in the last 7 days": archived whisper runs with status `done` whose end time is within the last 7 days. This needs a new query on the insights archive, since the existing one filters on start time. The text is left out when insights capture is off or the query fails **(my call: whisper cannot count removed runs, and the archive counts every workflow, not only auto-runs)**. Footer, right: "live from whisper · refreshed Ns ago", or `live from whisper at <state root> · refreshed Ns ago` when the app's root is not the one whisper would use by itself (section 1).

### 4. The run view

Opens inside the same insights surface, replacing the board until the operator goes back ("‹ runs", the runs tab, or Escape).

**Loads in two steps.** The header and the four facts come from the board's data and appear at once. The phase strip, the agent panes, the timeline and the halts section each show a "reading…" line until `show` returns. If the first `show` fails, the timeline area says so with a retry button and the header stays. If a later refresh fails, what is shown stays and the header gains "can't refresh · last read N ago" in the warning colour until a read succeeds **(my call)**. If the run leaves the list, the view returns to the board with one line saying the run is no longer listed. Opening the view moves keyboard focus to its back control.

**Header:** back control; run name; workspace, type, branch and elapsed time; the health word with age; the jump button (section 6).

**Banner,** under the header, only for parked, halted, stalled, lost its agents, setup failed, finished, canceled, quiet and usage limit: the state in words with its age when section 2 gives one, then whisper's `reason`. When `reason` is `null` the sentence is fixed **(my call; the prototype's richer sentences are illustrative)**:

| State | Sentence when `reason` is `null` |
| --- | --- |
| finished, canceled | "Its worktree is still here to review, merge or remove." |
| quiet, age known | `<agent> holds the turn and has shown no activity for <age>.` |
| quiet, age not known | `<agent> holds the turn, and whisper reports it as quiet.` |
| usage limit | "The run resumes by itself when the limit resets." |
| parked, halted, stalled, lost its agents, setup failed | "whisper gives no reason." |

**Phase strip:** the phases `show` returns, oldest to newest, each with its duration; ended phases marked done, the current one emphasised. Phases that have not started are not drawn (the prototype draws one; whisper does not report them). A phase with a `null` name is labelled "before the first phase". No strip is drawn when there is none.

**Four facts:**

1. Where it is: the phase and its position, by the table in section 3. With `progress`, a strip of `total` cells: the first `done` cells are done, the next one is current only when `current` is given and a cell is left, and the rest are to go. The strip shows counts; a cell does not stand for a particular task. No percentage and no time estimate.
2. Whose turn: the agent, or "no open turn".
3. Watched by: for a live run, the supervisor's display name and "waiting on this run now", or "nobody" and "no session is waiting on this run". For an ended run, the same text as its row (section 3).
4. Resumes: "J of MAX by the supervisor", then "O by you · R restarts".

**Agent panes,** one per agent, implementer first. Not drawn at all for a run whose setup failed. Each pane has:

- Agent name in its provider colour, its role, and an "its turn" tag on the turn holder, whose pane also gets the brighter border.
- State: for the turn holder, the run's health word; for the other agent, "waiting for its turn"; for an agent that is not alive, "session ended". Then "last acted N ago" from the agent's `lastEntryAt`. When that is `null` the text is left out: the agent may not have acted yet or its transcript may be unreadable, and whisper does not say which.
- Its latest messages from `lastMessages`, the newest two, each with its time.
- **Live session peek.** A read-only terminal widget showing the last screen of the agent's session, labelled "live session · last screen · read-only", with "output Ns ago" from the time the last bytes arrived. See section 5.

**Timeline.** One list for both agents, newest first.

- A vertical strip on the left carries a square node per phase and a round node per turn in the agent's provider colour. Clicking a node's row opens or closes it. Times are right-aligned: a range on phase and turn rows, a clock time on entries.
- A phase row shows the phase name, its duration and round count. A turn row shows the agent and the turn's `summary` on one line.
- On open, only the current phase and its newest turn are expanded.
- A turn's entries are fetched the first time it is expanded, 50 at a time; "show earlier entries of this turn" fetches the next 50 and is hidden when `nextCursor` is null.
- Entries of kind `message` are in the foreground colour and may wrap; tool calls are muted and stay on one line.
- Between two neighbouring entries more than 5 minutes apart, a line reads "Nm with no entry" in the warning colour. It states the gap and not a cause **(my call: the prototype's wording named a cause whisper does not report)**.
- Items whose agent is `ai-whisper` are drawn as turn rows labelled "ai-whisper" with a muted node.
- A two-way switch, "everything" or "what they said", hides tool calls and gap lines. "Collapse all" closes every phase and turn.
- While the newest turn is expanded and the run's state is `running`, its first page is refreshed with the view, and the header of the section reads "following"; otherwise "nothing new".

**Halts and resumes,** beside the timeline, newest first, from `history`: each halt with its reason; each resume with who gave it (the supervisor with "judgement resume N of MAX" and its display name, or "you" with the display name), its time and its instruction text; restarts, parks and usage-limit items in one line each. With none: "No halts so far. This run has not needed anyone."

### 5. The live session peek

The point is evidence that the session moved in the last minute. It is not a terminal to monitor.

- When a run view opens, the main process takes each agent's `sessionLog` path from the `show` result it just read, and checks that the path lies inside the state root of section 1, the same one `show` was told to read. A path outside it is not opened, and the pane shows "session log unavailable" in place of the widget.
- Both paths have symbolic links resolved before that check. A path that cannot be resolved counts as outside.
- It sends the renderer the last 256 KB of the file, then every appended chunk, until the run view closes or another run is opened **(my call on the size)**. If `sessionLog` is `null` at first and a later `show` gives a path, the peek attaches then.
- The renderer writes those bytes into a terminal widget of the kind the app's terminals use, with keyboard and mouse input disconnected and no scrollback. The widget emulates the size of the agent's own terminal, taken from `agents[].screen` in `show --json` (120 columns by 40 rows today), because the bytes position the cursor for that size. It displays 10 rows of it, ending at the lowest row that has text, at the pane's width from the left edge; the pane scrolls sideways for the rest **(my call; the prototype shows a few free-flowing lines, which these bytes cannot give)**.
- Because the bytes start mid-stream, the first frame may be wrong until the agent's next repaint. That is accepted.
- An agent that is not alive shows "session ended" in place of the widget. An agent that is alive with `sessionLog` null shows "no session log yet". While the first bytes are on their way it shows "attaching to the session".
- "Output Ns ago" counts from the agent's `lastOutputAt` until the first appended chunk arrives, then from the newest chunk.
- The age shown beside it is display only. It never changes the health word: an idle agent's screen also repaints.

### 6. Who watches, and the jump

- **Origin.** Every terminal the app spawns gets `AI_WHISPER_ORIGIN=phingoo:<terminal session id>`, next to `PHINGOO_TERMINAL_SESSION_ID`. whisper stores and returns the string without reading it.
- Display names are worked out where the terminal sessions are known. In the detached window, which has only restore snapshots, a name falls back to the workspace name and "terminal" when the running agent is not known, and the jump is carried out by the main window.
- **Display name.** For an origin of that form whose terminal session exists: the workspace name, then the agent the terminal is running when known ("desmondos · claude"), else "terminal". For an origin of that form whose terminal no longer exists: the workspace it belonged to when that is still known, with "(closed)". For any other origin string: the string itself, cut to 40 characters. For a null origin: "another session".
- **Jump button,** "go to <display name>", in the run view header:
  1. If the supervisor's terminal exists, activate its workspace, select its worktree session, focus that terminal, and close the insights overlay. From the detached window, bring the main window to the front first.
  2. Else, if `startedBy` names a terminal that exists, do the same for it, and the button reads "go to <name> (started it)".
  3. Else, if the run belongs to a workspace (section 1), select that workspace's main session, and the button reads "go to <workspace>".
  4. Else the button is disabled and reads "no session to go to".
- **Amended 2026-12-27.** The worktree session of a terminal is the one whose pane shows it, because panes move along with a folder. A terminal that no pane shows, such as a floating shell after a reload of the window, cannot be focused: the jump to it cannot be carried out, the path it was started in does not count, and steps 2 and 3 do not apply, because it exists. A jump that cannot be carried out, also because a dialog or a menu is open in the main window, changes nothing, and a message above them and the overlay says why; when the main process finds nowhere to go at the press, the message is in the window with the button.
- A live run with no supervisor shows "nobody is watching" wherever the supervisor would be named, except the run view's third fact, which has its own words (section 4). An ended run shows who started it instead (section 3).

### 7. Sidebar

A worktree is an auto-run's when its path, with symbolic links resolved, equals the `worktree` of a run in the list. When two listed runs share a path, a live run wins over an ended one, and otherwise the newest wins **(my call)**.

- **Mark.** A robot icon (`nf-md-robot_outline`, U+F167A, through the existing `.app-nf` utility) before the worktree's name, in the muted text colour, with the accessible label "auto-run". No text tag.
- **Card.** In place of today's workflow card for that worktree: line one is the phase and its position, by the table in section 3; line two is the health word with its age, by section 2.
- **Signal.** The row shows the app's existing signal for the tier in the table of section 2: the needs-you signal for "action required", the existing ready dot for "ready". The tier comes straight from the run list. It does not pass through the agent-status path, whose signals expire after two minutes, and it stays until the run's state no longer calls for it or the run leaves the list. For a worktree that is an auto-run's, the existing workflow-based signal is not raised; the run's health alone decides **(my call)**.
- **Workspace.** A workspace's header shows the highest tier among its runs, as in the prototype: when the workspace is folded, and in the collapsed sidebar's summary dot. This holds for a workspace whose worktree rows are not loaded, since the tier comes from the run list. Such a run has no row to mark until its workspace's worktrees are loaded.
- **Collapsed sidebar.** Rows there carry the signal only; no robot icon and no card.
- **Click.** "No terminals" means the session has no terminal tab of any kind, running or exited, and no floating shell. Clicking the row while the worktree has no terminals opens the run view (and the insights overlay if it is closed; if insights is detached, the detached window comes to the front showing it). Once the worktree has a terminal, clicking the row selects the session as for any worktree. Clicking the card always opens the run view. The card's click must not also select the session.
- The row's title text says that it is an auto-run and that its agents run in the background.
- Worktrees that are not auto-runs, including ones with a workflow that is not an auto-run, are unchanged.

### 8. States of the runs tab

- **Loading,** before the first read returns: the tab's frame with "reading runs".
- **No runs:** "No auto-runs in flight", and one sentence that runs appear when started with whisper and stay until their worktree is removed.
- **Read failed:** "Can't read runs from whisper", the message whisper printed, and a retry button. No rows.
- **Needs a newer whisper:** "This view needs a newer whisper", the installed version, and the sentence that the rest of the app is unaffected.
- **Whisper plugin not healthy** (off, not installed, degraded, incompatible or unsupported): "The whisper plugin is <status>", with the plugin's own status text. In the main window it offers the existing way to open the plugins panel; the detached window shows the text only. When the plugin leaves the healthy state, an open run view returns to the board in this state, peeks stop, and the sidebar's marks, cards and run signals are removed.

### 9. Design language

Every view follows the conformance checklist in `.claude/skills/phingoo-ux-design/references/design-language.md` in all four themes: square corners, solid separators, no shadows, monospace chrome, glyphs not emoji, existing tokens only, no alpha-blended hovers, keyboard reachability, reduced motion respected. The only blinking element is the cursor on "reading…" lines, and it is still under reduced motion and in the tui theme. No new colour token is introduced.

### 10. Project documents

`AGENTS.md`, under "Workflow Priorities", gains one sentence: the insights dashboard may show read-only status of auto-runs across all workspaces, and that view does not act on them. The line "Do not expand the product scope into multi-worktree comparison" stays.

## Added to the whisper spec for this board

Writing this document showed two gaps in the whisper spec. Both were added to it on 2026-12-25, after the operator left the call to the author (its decision rows 17 and 18).

1. **`stateSince` in `list --json`:** the time the run entered its current state, or `null`. Without it the board cannot show "halted · 9m ago" or "finished · 3h ago"; the only halt and park times are in `show`'s history, which the board does not read.
2. **The agents' terminal size in `show --json`,** for example `agents[].screen: { "cols": 120, "rows": 40 }`. Without it the peek would hard-code whisper's current size and break silently if whisper changed it.

## Decision log

| # | Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | Where the operator looks | a runs board in Phingoo; a live terminal view in whisper; the desmondos report plus a notification | Phingoo (operator) | The doubt starts at Phingoo's sidebar. A standalone web page was rejected as one more place to look. |
| 2 | Where in Phingoo | a tab in insights; its own overlay; a strip in the sidebar | A tab in insights (operator) | Insights already spans workspaces and detaches into a window for a second monitor. A widget on the overview tab was rejected as too small. |
| 3 | What the board lists | live runs only; live plus ended runs not yet cleared; everything | Live plus not yet cleared, one line for the rest (operator) | Finished work must stay in view until acted on; cleared runs are noise. |
| 4 | How "is it moving" is shown | raw facts; a judged word with its age | Word with age, proved by the run view (operator) | Most of the operator's asks were about runs whose listed state misled. |
| 5 | What "watch" shows | the timeline; the agent's raw terminal | The timeline, plus a rendered peek of the last screen (operator) | The peek is evidence of movement in the last minute, not a terminal to monitor. A text tail of the log is noise; a model-written digest was rejected. |
| 6 | Timeline shape | flat list with per-agent filters; one merged list grouped by phase and turn | Merged, newest first, collapsible, strip on the left, times on the right (operator) | "I don't want to see a wall of text." |
| 7 | Acting on a run | look only; look and jump; controls in the view | Look and jump (operator) | Controls wait until the board has proved its job. |
| 8 | Where the jump goes | the run's worktree session; the supervising session | The supervising session (operator) | The run's own worktree session is empty. |
| 9 | Signal when a run needs the operator | none; sidebar signal; system notification | Sidebar signal (operator) | "Light signal on the sidebar should be more than enough." |
| 10 | Marking an auto-run row | text tag; robot, loop or play icon | Robot icon (operator) | "Too much text there already." The robot stays true in every state. |
| 11 | What clicking an auto-run row does | open the run view; select the session and explain the empty area; move auto-runs out of the session list | Open the run view while there are no terminals (operator) | Most clicks on that row were mistakes. |
| 12 | Loading a run's detail | preload for every run; load on open | Load on open (operator) | No work for detail nobody looks at. |
| 13 | Who computes the facts | whisper; Phingoo parsing whisper's files | whisper **(my call, shown to the operator)** | A format change in whisper would otherwise break the app silently. |
| 14 | The existing workflow dialog | fix it here; remove it; leave it | Leave it, separate bug **(my call; differs from what I told the operator, see hand-over)** | It still belongs to workflows that are not auto-runs, which have no run view. |
| 15 | Count of dealt-with runs | from whisper; from the insights archive | The archive, worded "workflow runs ended" **(my call)** | whisper deletes a removed run's record. |
| 16 | Refresh rates | event-driven only; fixed intervals | 10 s visible, 30 s otherwise **(my call)** | Simple and bounded. Each read starts a whisper process, so faster is not free. |
| 17 | Gap lines in the timeline | name a cause; state the gap only | State the gap only **(my call)** | whisper does not report why an agent was silent. |
| 19 | Telling an old whisper from a failed read | any failure means too old; version check | Version check **(my call)** | Otherwise one busy database would switch the board off until a re-probe. |
| 20 | The run signal and the existing signals | reuse the agent-status path; derive from the run list | Derive from the run list **(my call)** | The agent-status path drops a signal after two minutes, and the workflow signal would light up a usage-limit wait. |
| 21 | Peek geometry | 8 free rows; emulate the agent's terminal and show its lower rows | Emulate **(my call)** | The bytes address a 120 by 40 screen and are garbled in anything smaller. |
| 18 | A canceled run whose worktree remains | hide it; list it | List it under "needs you", muted, no signal **(my call)** | whisper's `--live` returns it, and it awaits cleanup. |
| 22 | Which state root counts | the root `whisper env` reports; the app's own, passed to every command | The app's own **(my call)** | The workflow cards and the insights archive already read it, and one root for reading and for the containment check leaves nothing to disagree. |
| 23 | Age of a quiet run on the board | the run's `lastEntryAt`; `show` for every quiet run; only what the list proves | Only what the list proves, exact in the run view **(my call)** | The run's `lastEntryAt` can be the other agent's. Reading `show` for runs nobody opened goes against decision 12. |

## Acceptance criteria

1. With the whisper plugin healthy and a whisper that supports the whisper spec, the insights dashboard has a "runs" tab in the overlay and in the detached window.
2. The runs tab lists exactly the runs `whisper auto-run list --json --live` returns, in "needs you" and "in flight" groups according to the table in section 2, and draws no empty group.
3. Each row shows the health word, with its age when section 2 gives one, run name, workspace or "not a workspace", the phase with its position from the table in section 3, the turn holder or "no open turn", and elapsed time. Under "watched by", a live run shows the supervisor's display name or "nobody is watching"; an ended run follows criterion 39.
4. The tab label shows the count of runs that need the operator, and no number when it is zero.
5. A run in a state the app does not know is shown in "needs you" with the raw state as its word.
6. Clicking a row, or pressing Enter on a focused row, opens the run view. Its header and four facts are visible before `show` returns; the agent panes, timeline and halts section each show a reading line until it does.
7. **Visible on click:** an end-to-end test clicks a board row and asserts that the run view's header and timeline are displayed inside the viewport with non-zero size. The same assertion is made after clicking a marked sidebar row and after clicking its card.
8. When `show` fails, the timeline area shows an error with a retry button, the header remains, and retry reads again.
9. The timeline shows phases and turns newest first; on open only the current phase and its newest turn are expanded; clicking a phase or turn row toggles it.
10. Expanding a turn fetches its entries once; "show earlier entries of this turn" fetches the next page and disappears when no older entry remains.
11. "What they said" hides tool calls and gap lines; "everything" restores them; "collapse all" closes every phase and turn.
12. Two neighbouring entries more than 5 minutes apart have a gap line between them that names no cause.
13. The halts section lists every `history` item newest first with the fields section 4 names, and the empty sentence when there are none.
14. Each agent pane shows role, state, the "last acted" age when the agent's `lastEntryAt` is not `null` (and no such text when it is), and up to two latest messages; the turn holder's pane has the "its turn" tag.
15. The peek shows bytes from the agent's session log: an end-to-end test appends a line to a fixture log and sees it in the widget within 3 seconds.
16. Typing and pasting while the peek has focus send nothing anywhere, and no IPC call from the renderer carries a filesystem path.
17. Every auto-run command the app runs has `AI_WHISPER_STATE_ROOT` set to the app's state root, also when the app inherited another value. A `sessionLog` whose resolved path is outside that resolved root is not opened, and the pane shows "session log unavailable".
18. Closing the run view stops the peek's file reads.
19. Terminals spawned by the app have `AI_WHISPER_ORIGIN=phingoo:<their terminal session id>`.
20. The jump button follows the four steps of section 6 in order, with the label each step names; step 1 ends with the supervisor's terminal focused and the overlay closed.
21. A worktree whose path matches a listed run shows the robot icon with the accessible label "auto-run", and the two-line card of section 7, whose first line follows the table in section 3.
22. A run that needs the operator raises the signal tier of section 2 on its row and on its collapsed workspace; a working, quiet or usage-limit run raises none.
23. Clicking a marked row with no terminals opens the run view and does not select the session. After a terminal is started in that worktree, clicking the row selects the session, and clicking the card opens the run view without changing the selection.
24. A worktree that is not an auto-run's looks and behaves as before this change.
25. With an older whisper, the runs tab shows the "needs a newer whisper" state, the sidebar is as before this change, and no error toast appears.
26. The loading, no-runs, read-failed and plugin-not-healthy states of section 8 each render with the text given there.
27. After a failed list read the board shows no rows.
28. No read of a kind starts while the previous read of that kind is running.
29. The footer shows the 7-day count from the insights archive and the time since the last refresh.
30. Every item of the conformance checklist holds for the runs tab, the run view and the sidebar changes in dark, light, warm and tui, and this is stated per theme in the final report.
31. Every interactive element in the new views is reachable and operable by keyboard, and Escape in the run view returns to the board.
32. `AGENTS.md` carries the sentence of section 10.
33. New styles live in a feature module under `src/styles/modules/`, and `pnpm lint` passes, including the CSS architecture check.
34. Tests leave no files behind outside the test run's temporary root.
35. A list read that fails with a whisper new enough shows the read-failed state and is retried on schedule; it never shows "needs a newer whisper".
36. A reading with `phase`, `turn` and `quiet` all `null` for a run that had a phase one reading earlier does not change that run's row or signal.
37. A halted run's signal is still shown 5 minutes after the halt. A run in `limit_wait` whose workflow is halted raises no signal.
38. A folded workspace's header shows the highest tier among its runs.
39. An ended run (`done`, `canceled` or `setup_failed`) shows `<starter> started it` under "watched by" on its row and in the run view, or a dash when `startedBy` is `null`. It never shows "nobody is watching" and is not counted as unwatched.
40. The banner appears for the states section 4 lists, with whisper's reason or, when it is `null`, the fixed sentence for that state, and not for working or starting. A quiet run whose other agent was active a minute ago never shows one minute as its quiet time, on the row, the card, the header or the banner. A run with `quiet` true and `lastEntryAt` null reads as quiet.
41. The phase strip shows only phases `show` returned.
42. The time-range control is not shown on the runs tab, and the tab order is overview, workspaces, runs, memory.
43. Two listed runs with one worktree path: the live one drives the sidebar row.
44. With the run view opened from the sidebar, Escape returns to the board.
45. The timeline header reads "following" only while the run's state is `running` and its newest turn is expanded.
46. Turning the whisper plugin off with a run view open returns to the board's plugin state, stops the peek's reads, and removes the sidebar marks.
47. A run matched to a workspace through a linked worktree's `repoRoot` shows that workspace's name.
48. When the app's state root differs from the one whisper would use by itself, the board lists the runs of the app's root and the footer names that root. When they are the same directory, the footer names none.
49. `progress` of `{ done: 1, total: 2, current: null }` reads "1 of 2 tasks done" with one done cell and no current cell; a `current` of `3b` reads `task 3b of <total>`; a phase with neither `progress` nor `round` shows its name alone.

## Verification

- Run the checks the repository's CI workflow files run, exactly as they run them, and they pass.
- The end-to-end suite gains tests for criteria 2, 6, 7, 10, 15, 20, 23 and 25, using a whisper stub that serves the JSON of the whisper spec. Existing end-to-end tests still pass.
- Unit tests cover the readings a healthy run seldom gives: criteria 39, 48 and 49; a `null` `reason` in every banner state; `quiet` true with the other agent's newer `lastEntryAt`, with a `null` one, and with `turn.since` later than both; and an agent with no `lastEntryAt`.
- By hand, with a whisper that implements the whisper spec and one live auto-run: open insights, open the runs tab, open the run, watch the peek move, expand an older turn, press the jump button, and confirm the supervising terminal is focused. Repeat from the detached window.
- Open the prototype beside the running app in each of the four themes and compare the runs tab, a healthy run view and a halted run view.

## Left to the builder

- Where the new code lives, within the rules of `AGENTS.md`: a service beside the whisper plugin's, shared contracts for the IPC, and a renderer feature folder with `components/`, `hooks/` and `logic/`.
- Whether the existing whisper event socket can trigger an early refresh; the intervals above are the floor of correctness, not a ceiling on freshness.
- How the peek's bytes are delivered and how the file is followed (watching or polling), within the 3-second criterion.
- The exact wording of ages ("2m ago", "1d 4h"), following the sidebar's existing age formatting.
- How a terminal's running agent is known for the display name, using what the app already tracks.
- The fixture format of the whisper stub.
