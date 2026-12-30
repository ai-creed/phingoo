# Evaluating attention detection

Phingoo's sidebar says whether each terminal's agent is working, waiting for you, ready or failed. It learns this from
the agents' own status reports (`report_session_status`), from patterns in terminal output, from workflows and from
process exit. A new **candidate** detector reads the rendered screen and, at the end of a turn, the agent's last reply.
This guide says how to measure it and what would have to be true before it takes over any decision.

**The candidate decides nothing in the app.** It changes no sidebar row, badge, phone report, sound, notification, task
text or resume registration. It covers Claude Code and Codex only. It calls no model and no network. Not evaluated here:
other agents, plain shells, and token savings from dropping self-reports.

## Modules

| Path | What it does |
| --- | --- |
| `services/attention/screen/` | Reads one rendered screen per CLI; a reading must hold for its settle time. |
| `services/attention/candidate-tracker.ts` | Follows turns in one terminal and publishes the candidate state. |
| `services/attention/conversation/`, `transcript/` | Binds a terminal to its conversation and reads that turn's reply. |
| `services/attention/intent/` | Fixed rules: does a finished reply ask for something, or is the work ready? |
| `services/attention/shadow/` | Runs the candidate beside the app and writes the capture files. |
| `scripts/attention-eval/` | Local tools that score the candidate and write reports. The app never imports them. |

## Live capture

Capture is off unless a development build is started with it:

```sh
PHINGOO_ATTENTION_EVAL=1 pnpm dev
```

| Variable | Default | Meaning |
| --- | --- | --- |
| `PHINGOO_ATTENTION_EVAL` | unset (off) | `1` turns capture on. |
| `PHINGOO_ATTENTION_EVAL_DIR` | `<userData>/attention-eval` | The capture folder. |
| `PHINGOO_ATTENTION_EVAL_MAX_MB` | `200` | Size cap in MiB. Zero, negative or not a number means the default. |

Packaged builds ignore all three. The legacy `AI14ALL_` names are still read when the `PHINGOO_` name is unset. On
macOS the default folder is `~/Library/Application Support/Phingoo/attention-eval`.

Only one app instance writes to a folder at a time. A second one runs without capture and logs one warning:
`attention capture is off: another instance is writing to its folder`. Give it its own `PHINGOO_ATTENTION_EVAL_DIR`.
Capture is also off, with a warning, when the folder is inside a Git worktree, also by way of a link, when its
`writer.lock` is a link, or when it cannot be used. It stops for the rest
of the run after a disk error. Writing never holds up terminal input or output. Reading the transcript of a very long
turn can pause the app for a moment: a limit to measure before any promotion.

Terminals are watched once their workspace has been opened in the current run of the app.

### What is stored

**Screen snapshots hold whatever was on the screen**: source code, file paths, tokens, anything a command printed. Treat
the folder as sensitive.

- Candidate state changes, with the rule that gave them, the terminal ID and the worktree path.
- The agents' status reports, and the terminal, turn and conversation ID each was matched to, or why none was.
- The states the app showed, per worktree.
- Screen snapshots: at state changes, at disagreements with a report, and at random 5 to 15 minutes apart per terminal,
  the random ones only while an agent is known to run there.
- Timing gaps, unreadable screens and a count of dropped records.

The folder is created with mode `0700` and its files with `0600`. Files are named `events-<date>.<n>.jsonl`; the only
other file is `writer.lock`. The store removes only regular files that have that event name and whose whole first line
is one of its own records. A file without any line break, as a crash can leave it, also counts as its own if it begins
with a record's first fields, up to the terminal ID or the worktree path (for a count of dropped records, the count). So
a record that would not pass this check as the first line of a file is not written but counted as dropped: one over 5
MiB, or with an ID, a time or a state that the check does not take. Anything else in the folder stays, whatever its
name. That holds for a file put in place of the one being written too: it stays, and the store goes on in a new file.

- **Cap.** The oldest files are removed to stay under the cap. Only files named `events-*` count towards it. One that
  the store did not write is never removed; if such files exceed the cap on their own, nothing is written.
- **Expiry.** Files expire 7 days after their UTC date, checked at start and hourly. A development build started
  *without* capture also removes expired files at start. A custom folder is cleared only while
  `PHINGOO_ATTENTION_EVAL_DIR` names it.
- **Turning it off.** Quit and start again without `PHINGOO_ATTENTION_EVAL`. Nothing new is written.
- **Deleting it now.** Quit the app, then remove the folder, for example
  `rm -r ~/Library/Application\ Support/Phingoo/attention-eval`.
- Records still queued when the app quits are lost.

## Commands

All commands run as `pnpm attention:eval <subcommand>`; with no subcommand it prints the usage lines below. Commands
that write refuse a destination inside a Git worktree. That goes for every file they write, wherever links on its path
lead, also to a place that does not exist yet: neither the folder that holds the file's name nor what that name leads to
may be in one. Links to folders outside Git are fine. Keep recordings and reports
outside the repository; the usual place is `~/phingoo-attention-corpus`. Never commit a corpus, capture, label or
report.

### Preserve the recordings

```text
preserve --repo <dir> --dest <dir> (--commit <rev> | --verify-only)
```

```sh
pnpm attention:eval preserve --repo . --commit 69e2e28399edb6650ecd3af0c12c247439a2614a \
	--dest ~/phingoo-attention-corpus
pnpm attention:eval preserve --repo . --dest ~/phingoo-attention-corpus --verify-only
```

The recordings come from pull request 42. `--verify-only` compares the copy with commit
`69e2e28399edb6650ecd3af0c12c247439a2614a`, so that commit must still exist in the repository: keep the pull request's
branch, or tag the commit. A copy that was interrupted can be run again. `preserve` stops before it writes anything if a
file it would write is there with other content or would lie inside a Git worktree. `--verify-only` names the files that
do and then fails.

### Replay the recordings

```text
replay --corpus <dir> --out <dir> [--split corpus|heldout] [--cli claude|codex] [--recording-cpus <n>]
```

```sh
pnpm attention:eval replay --corpus ~/phingoo-attention-corpus --out ~/phingoo-attention-corpus/reports/replay
```

Runs the candidate and the shipped regex policy over the same recordings, on the live detector's timing code. The
held-out recordings are opened only with `--split heldout`. `--recording-cpus` is the CPU count assumed for a recording
that noted none; recordings made on an overloaded host are skipped.

### Score saved conversations

```text
history split [--home <dir>] --file <history-split.json> --seed <n> [--limit 200]
history score [--home <dir>] --file <history-split.json> --out <dir> [--cli claude|codex] [--cache <dir>]
history label --cli claude [--home <dir>] --file <history-split.json> --cache <dir> [--max 40] \
	[--side evaluation|tuning]
history errors [--home <dir>] --file <history-split.json> [--cli claude|codex] [--show-text]
```

```sh
pnpm attention:eval history split --file ~/phingoo-attention-corpus/history-split.json --seed 7
pnpm attention:eval history score --file ~/phingoo-attention-corpus/history-split.json \
	--out ~/phingoo-attention-corpus/reports/history
pnpm attention:eval history errors --file ~/phingoo-attention-corpus/history-split.json
pnpm attention:eval history label --cli claude --file ~/phingoo-attention-corpus/history-split.json \
	--cache ~/phingoo-attention-corpus/labels
pnpm attention:eval history score --file ~/phingoo-attention-corpus/history-split.json \
	--cache ~/phingoo-attention-corpus/labels --out ~/phingoo-attention-corpus/reports/history-labelled
```

The `split.json` in the same folder belongs to the recordings and holds none of your conversations. `--home` is the
folder that holds `.claude` and `.codex`; it defaults to your home. `split` draws up to `--limit` recent terminal
conversations per CLI and puts half aside for evaluation. It refuses to overwrite a split, and a split made under
another file name after tuning is not fresh evidence. `errors` lists disagreements and a sample of agreements, on the
**tuning** side only; `--show-text` needs `--cli claude` and prints reply text, so whoever reads that terminal, an agent
included, gets it. `score` with `--cache` needs a cache that `label` has made. Do not run two `label` commands on one
cache at once.

### Score a live capture

```text
live --capture <dir> --out <dir>
```

```sh
pnpm attention:eval live --capture ~/Library/Application\ Support/Phingoo/attention-eval \
	--out ~/phingoo-attention-corpus/reports/live
```

It reads only the event files, so the app may still be running. A line that is cut off or foreign is skipped and
counted.

- A report counts only when it was matched to one terminal and one turn. Others are counted by reason.
- Nothing is timed: there are no delays, and every row reads *insufficient evidence*.
- `active` is evidence of working, `ready` of ready, `failed` of failed. `waiting` does not say which kind of wait, so it
  counts only in the combined waits. A state reported twice in a row counts once.
- A claim of a finished turn (ready, a question, failed) is wrong only where the turn's last report says it ended
  otherwise, and such a claim is never a hit. No report can show a working or prompt claim wrong, so working has no
  precision. Neither has conversational waiting: a right question reported as `waiting` is not scored in its row, so only
  wrong ones would count.
- A turn that began before the oldest record kept is neither a hit nor a miss.
- The states the app showed are only counted.

### Put the reports side by side

```text
report --in <dir> --out <dir>
```

```sh
pnpm attention:eval report --in ~/phingoo-attention-corpus/reports --out ~/phingoo-attention-corpus/reports/all
```

Reads every `report.json` below `--in` and writes `report.md`. It refuses an `--out` folder that holds a `report.json`,
since that is another command's report. Each row keeps the name of its report's folder, and nothing is added up across
folders. The IDs of missed cases come along, also those of the combined waits. A foreign `report.json`, one that is
damaged or whose counts contradict each other, or a folder that cannot be listed, is named and skipped. A row stored as
*eligible* is judged again by today's rule: only a `recording` row can stay so, and no outcome is ever raised. The
merged report promotes nothing.

## What each label source can show

| Label source | Can show | Cannot show |
| --- | --- | --- |
| `recording` | Timed states from real-model sessions: working, prompts, failures, with delays. | Ready against a question in prose; every recorded wait is a permission request or forced dialog. |
| `self-report` (history) | How a saved turn ended, by the agent's own claim: ready, or some wait. | Anything about the screen or timing. The claim may be wrong or missing. |
| `self-report` (live) | Whether the candidate said what the agent reported, in the same terminal and turn. | Delays, wrong working or prompt claims, the precision of conversational waiting. |
| `model` | One model's reading of a request and its final reply. | Earlier turns, screens, timing. It is not human-verified. |

Proxy labels (self-report, model) never make a row eligible.

**What is sent to a model.** Only `history label --cli claude` sends anything. It sends Claude excerpts to Claude and to
no one else: for up to `--max` replies drawn in a fixed random order, the preceding request and the final reply. Only the
detector's own rule names are cut out; a text that holds a status report is refused whole, because a cut can take apart
what shows that the text around the report gives the answer away. Nothing is sent if the request or the reply, before or
after that cut,

- holds JSON that the readers of captures and recordings accept: a record of the capture, a captured screen, a header or
  line of a terminal recording (asciicast v1 to v3) or an event of the recorder;
- holds a part of one that is cut off or written as code;
- mentions the status tool or holds a status report;
- names a state after `state`, `status`, `candidate`, `label` or `verdict`: right after it, or as a value inside such a
  key of a whole object, in JSON or in the same data written as code; or
- holds a field of our own and a state, wherever the two stand in the request and the reply.

For the last rule the words `predict…`, `self-report…`, `intent…` and `capabilit…` with any state are enough, in
sentences too. With `candidate…`, `label…` or `verdict…` the state has to stand as a value:

- right after a colon, an equals sign, a long dash or a plain arrow (not an emoji); or
- with no word beside it, and no full stop but that of a list number at the start of a line or behind a space: alone in
  its line, a list, a cell, a column, quotes or bold. A sign, an emoji or a number behind it changes nothing. A number
  in front of it is allowed at the end of a line or of a column made of spaces.

The states are all that the capture, the recorder, the screen readers and the reports use. Escapes are undone before
each of these checks, up to eight times over. All of these checks together refuse about 440 of 6,100 saved Claude
replies.

Not every spelling can be listed. These are the kinds known so far that are still sent; others can be sent too:

- in a text with `candidate`, `label` or `verdict`, a state beside other words, a full stop (but that of such a list
  number), digits other than 0 to 9, or a space other than the ordinary one or a tab, unless it directly follows
  `candidate(s)`, `label(s)`, `label(l)ed` or `verdict(s)` ("label is ready") or one of the signs above;
- in such a text, a state joined to another word or a number by a hyphen, an underscore or nothing
  (`waiting-for-input`, `turn-3-waiting`, `isWaiting`), unless it directly follows one of these words and has no letter
  right behind it ("verdict: waiting-for-input");
- a state behind a number inside a line or a cell of such a text ("3 failed, 12 passed");
- `none` and `done` elsewhere in a text with a `label` or a `verdict`, as in a table of review results. They count only
  right after the word, inside its value, or if the word's colon or equals sign opens a bracket or ends the line,
  without bold or italic marks;
- an answer in words of its own, such as "I expect a question here";
- "Status: done", with which agents end many a reply;
- a state that neither follows `state` or `status` directly nor is a value inside such a key of a whole object, as in
  "Status for turn 3: waiting", further down in a list or in YAML, or in an object that is cut off;
- an event of the recorder as YAML, unless a state follows its `state` directly;
- text escaped in ways other than those of JSON; and
- a terminal screen pasted as plain text, which cannot be told from other text.

Each excerpt goes to a fresh headless session (`opus`) with no tools, no MCP servers, no persistence and an empty
working folder. The session first answers a fixed probe, and the excerpt follows only if that turn shows it is clean. A
sign that isolation failed stops the run. **Codex text is never sent**, because Codex cannot be run with its tools
removed. The files of live captures and recordings are never sent.

## Decisions

- Promotion is not built. The tools report; each promotion is a separate reviewed change.
- Runtime code is in `services/attention/`, tools are in `scripts/attention-eval/`.
- The screen readers say `idle`, and the tracker decides whether that ends a turn. A user-opened menu reads `unknown`.
  Question text is never kept in a verdict.
- An exit is the CLI's closing line, and only what stands below the last one on the screen is read. An exit line that was
  not there with the agent ends it, however much output has followed. One that was there already is an earlier agent's
  and says nothing. The terminal itself is asked which line it is, since all exit lines of a conversation read the same:
  they are followed as they scroll, wrap or are cleared. Where no agent was seen yet, the line counts if it is among the
  last 12 rows and nothing below it is an agent's own. Prompt marks, status lines and half an input box are not: a shell
  can print them. A dialog below it counts if the cursor is not where a shell leaves it (Codex: column 0).
- The alternate screen keeps no lines, so nobody can tell whose an exit line there is. It ends no agent, but unless an
  agent's own screen stands below it, no dialog counts until one is seen again.
- A dialog quoted in a reply or typed into a draft is no prompt: the option that the cursor is on has to belong to it.
  For Claude that means one list with one mark, the cursor on the marked option (on the mark or behind it), and the key
  hint below the list in line with the mark. Below a reply's bullet, however far up it stands, a list is a quotation. A
  single option and a list without numbers always need that hint (or the first-run heading): without it they can be a
  panel that the user opened. Two or more options whose numbers follow each other can do without it, if one of these
  shows that the selected one is no prompt below a quoted list:
  - the cursor is exactly on the mark, where the recorded dialogs keep it;
  - another numbered option follows (in column 0 only under a full-width rule);
  - the dialog goes on below: behind a blank line, a line in line with the mark. So a plan still waits while feedback is
    typed into its last option. Once that text wraps and the cursor is on its second line, it reads `unknown`.

  Marks elsewhere on the screen, such as a shell's `❯` or a `>` inside an option's text, say nothing. A list two or more
  spaces in, where a reply's text stands too, needs its full-width rule above it or the cursor exactly on the mark.
- Some screens look the same live and copied, and read as a wait:
  - a quoted dialog or marked numbered list with no bullet, input box or rule in sight and the cursor exactly on its
    mark;
  - a shell prompt in column 0 with the number that comes next (`❯ 3. go`), below a quoted numbered list in the same
    column whose bullet is out of sight, if behind a blank line a further line stands in line with the prompt, such as a
    status line or a program's output.
- A numbered panel of Claude's own without a known key hint reads as a wait if the user opens it during a turn. After an
  idle screen it reads `unknown`.
- Another program's numbered menu can read as a wait too, but only in a terminal that the app has as Claude's, before the
  agent was seen or after a line such as `claude --version`. After a recognized exit there is no verdict, and after an
  idle agent it reads `unknown`.
- The reverse is a dialog whose cursor rests on the empty line below it, where a printed one leaves it: that reads
  `unknown` until the cursor is on the marked option. It can last: a menu of 2.1.118 stood so for 8.9 seconds in a
  recording. Only the screens that end on "Press Enter to continue" keep the cursor there.
- When a short terminal leaves only one option of a list on the screen, and other text stands between it and the key
  hint, a Claude dialog reads `unknown`.
- After an exit a dialog or an error may be text that a shell command printed, so neither counts until an agent is known
  to be there again.
- A shell prompt can look like an input box. One counts by itself only with its footer (Codex) or closing rule (Claude)
  under the cursor. Without that it reads `unknown` until an agent was seen idle or working since the start or the last
  exit; a launch line alone is not enough.
- A settled failure counts as the agent having rested, so a later prompt starts a new turn. A turn end that an overlay
  withdrew is verified again when the composer returns.
- A conversation is bound by a `register_agent_session` call seen while running, or a whole resume command typed into a
  terminal with no running agent. The call's `provider` has to be the program its command starts (`claude` or `codex`);
  under any other name it is ignored. Saved registrations are not trusted.
- Which conversation a terminal holds follows the newest of its exit, its resume or launch line and its registration, in
  the order they happened, not the order in which the app confirmed them. An exit line that is on the screen when a line
  or a registration is sent is older than that.
- What the app publishes about a terminal can end a name, whether it is held already or its registration is still on its
  way. "Another program's agent" ends every name but that program's own. "No agent" ends a registration's name; one from
  a typed line stays until the app has recognized its agent, since the app says that of every shell before. A publication that says the
  same as the last is no news, whatever the terminal is called now.
- An agent is in a terminal from the first screen that only an agent draws, menus included, or from its registration,
  until a new exit line, or until the app says that none is there. Screens in between that say nothing change nothing.
  For this a terminal without a tracker is looked at too, at most every 100 ms and only while it prints. Nothing is
  written down about it.
- A turn's start and end belong together only by ID. The first turn needs a start marker no older than the terminal, the
  last exit and the last whole `claude` or `codex` line sent to its shell; later ones none older than the previous turn
  end. A turn begun before another terminal let go of the conversation does not count and reads `unknown`.
- The reply is read for up to two seconds after a settled end. No read starts later, nor does any part of one: listing
  the folders, opening the file, reading a further piece of it, or reading it again. The last read is due at 1.9 seconds,
  so that a slightly late timer still counts. An answer may take 250 ms more. The status call behind a report is looked
  up under the same rule, counted from the report's arrival, also while an earlier report is still being looked up. A
  turn starting more than 16 MiB from the end of its transcript is unknown.
- An empty completion is retried, then unknown. Truncated, refused, interrupted and aborted replies are unknown.
- `ready` needs a statement of completion and nothing that could ask, block or wait. Courtesies are recognized only from
  a closed list, as whole sentences. In doubt the answer is `unknown`.
- Code blocks, quotes and introduced examples are ignored. A quote may go on over a line break. In curly double marks it
  may also span blank lines, and its text has to touch both marks; in other marks it has to end a sentence. An earlier
  unanswered question blocks `ready`.
- A quote of more than 500 characters (200 in single marks) is ignored too if its text touches both marks and all such
  marks of its paragraph or list item pair up. In straight marks it also has to end a sentence. Any other pair that far
  apart leaves a doubt if its first mark is not right after a word or number, its last not right before one, and no such
  mark is left over: where only the text between them would make the reply a wait, the reply is `unknown`.
- A report is confirmed only if its worktree has one live agent, that agent's conversation is bound, and the transcript
  holds the matching status call, made within 5 seconds before the report and after the worktree's previous report of
  that state.
- A wait without a kind (`waiting`, or a regex prompt) appears only in the combined-wait figures.
- Recordings: a `done` label cannot separate ready from a question, so it feeds only a turn-end diagnostic. A failure
  known only from the exit code belongs to the process lifecycle. Only real-model sessions are scored; scripted-model
  and no-login sessions are listed apart.
- History: only interactive terminal conversations. Conversations that share a copied prompt or come from one another by
  a fork stay on one side, and a copied reply counts once.
- A Codex fork repeats its parent's turns at the start of its own file. Those are never its replies, and the file of a
  Codex subagent is not read as a conversation.
- Outcomes: a measured failure is *below threshold*; anything unmeasurable, untimed or without an agreed minimum is
  *insufficient evidence*. No minimum is agreed yet.
- Capture: one writer per folder; 200 MiB; 7 days; a wake more than one second late is a timing gap; records dropped
  because the queue or the folder is full, or because the store could not remove them again, are counted, and a count
  that finds no room waits until there is some; the shadow stops only when the app really quits.

## Known limits

- **Screen readers** know the layouts of the recorded CLI versions. A new version or an unlisted dialog reads `unknown`
  or is missed. An unlisted screen reached from a known menu can read as a wait. A CLI version whose screens are never
  recognized leaves no random snapshot either.
- **Exits** can be missed or misread with a named session, a pane of fewer than 20 columns, a shell prompt that looks
  like the CLI's own, or old rows left below the exit hint. In wider panes an exit line that wraps is read whole. One
  that is cleared or scrolls away before the screen is sampled (at most 100 ms) is missed too, and a dialog printed after
  it can read as a wait. The reverse: a quoted exit line that a resize breaks exactly at its start, or one in column 0
  of a live agent's output, counts as an exit, and the agent then has no conversation until it registers again. So does
  an old one that a program moves by scrolling a part of the screen that does not begin at its top.
- **An agent started again** in a terminal that another one left may open on a dialog or an error. That reads `unknown`
  until the agent is first seen idle or working, unless its launch was recognized: a `claude` or `codex` line sent whole,
  or a registration. A line typed key by key or an alias is not recognized. A recognized line that starts no agent, such
  as `claude --version`, or a printed screen of an agent idle or working, lets a dialog printed later read as a wait.
- **A resume line counts from the moment it is sent**, before the app says which agent runs there. If the line fails, the
  terminal keeps its claim on the conversation, and another terminal holding it reads `unknown` until the first one
  exits, is sent a `claude` or `codex` line that does not name it, or the app sees another program's agent there. An
  agent of the same CLI takes the claim over; any other command leaves it standing.
- **A message can be taken for a shell line.** A line that reads like a `claude` or `codex` command is a message only
  where an agent of either CLI is known to be. It counts as a launch or resume line if it is sent before the agent has
  drawn anything or registered, or to another program such as Cursor or Antigravity. After an agent left it also counts
  as one until the next agent has drawn its whole input box, if that one was started by an alias or key by key and has
  not registered. So it does where all that was seen is a Codex dialog with the cursor in column 0, in a terminal that
  the app does not have as Codex's: a shell command can print that.
- **A shell line can be taken for a message** after an exit that nobody saw, such as that of an agent that was killed, or
  after a shell command printed a whole screen of an agent. The next conversation then has no name until it registers,
  the app says that no agent is there, or an exit is seen.
- **A shell prompt of only `› `** looks like Codex's composer. A `claude` or `codex` line sent there counts as a launch or
  resume line as long as the prompt is empty, with nothing beside or below it, or once an agent has left the terminal. In
  a terminal where none has left yet it is taken for a message if more is drawn there, such as a right-hand prompt.
- **An old turn can be taken for the first new one** when a conversation last used outside the app, or in a terminal that
  never named it, is resumed by a line that is not recognized, in a terminal older than that turn.
- **Very short turns** that fall between samples can be missed, leaving the previous turn's result shown.
- **Intent rules** are English only. A wording outside their lists gives `unknown`. Finished replies with caveats are
  not called ready. Some descriptions of a product's own prompt can read as a wait. Work described without a listed form
  next to a finished step can read as ready. Some unlisted statements of a skipped step or a need can too.
- **Some quotes count as the reply's own words.** One that goes on over a line break or is long, if a mark of its kind is
  left over beside it, such as an inch mark or the one in `the users' data`: in its paragraph or, for a quote over blank
  lines or list items, anywhere in the reply. Also one that holds a code block, a block quote or a table.
- **Two stray marks can count as a quote.** A request between two marks that could be its two ends, such as `the '90s`
  and `the users' data`, reads `unknown`. If they look like a quotation in every respect, what stands between them is
  ignored.
- **Codex** sessions registered with `codex resume --last` have no conversation ID, so their replies are not read.

## Fresh evidence decides

The old held-out split has been evaluated before and its contents are readable, so it is regression data only. Promotion
needs **fresh recordings** made after the rules being judged were fixed. In saved conversations, the evaluation side of
the split was read for scores only; rules changed afterwards only for faults shown on invented replies, and a score
taken before such a change is superseded.

These tools contain no recorder. A fresh recording has to hold a session answered by a real model, labels timed
independently of the detector, and the layout of the corpus folders: `<split>/<cli>/<version>/<id>/` with
`session.cast`, `events.jsonl` and `meta.json`.

## Promotion checklist

Nothing here is promoted. Before any capability is, its row must pass on fresh, independently timed evidence: precision
and recall strictly above 99%, p95 delay below 2 seconds, and zero runtime model tokens. Then check each item:

- [ ] The change is separate, reviewed and reversible, and covers one CLI and capability (or an explicitly listed group).
- [ ] States map as: working to `active`, both kinds of wait to `waiting`, ready and failed to their namesakes. Idle
      before a first turn stays neutral.
- [ ] `unknown` withdraws the candidate and returns control to the existing fallback. The detector leads only for the
      promoted capabilities.
- [ ] A fresh self-report from the same turn is the fallback when promoted evidence is missing; without one, the existing
      fallback chain applies.
- [ ] Decisions that are not promoted stay with the self-report.
- [ ] A promoted ready never clears an unresolved wait.
- [ ] Workflow suppression, lifecycle failure, task text and resume registration are unchanged.
- [ ] The other CLI and the other capabilities stay unchanged.
- [ ] Unsupported agents and plain shells behave as before.
- [ ] A test shows rollback to the previous behaviour.
- [ ] A minimum amount of evidence per capability was agreed beforehand, rare failures first.

If the fixed intent rules stop improving, keep selective self-reporting.
