# Auto-runs board: hand check

The end-to-end suite runs the board against a whisper stub. This check runs it against a real whisper and one live
auto-run.

## Before you start

1. Use a whisper above 0.24.0 that implements the auto-run spec. `whisper env --json` prints `engineVersion`. A whisper
   built from source that still says `0.24.0` counts as too old.
2. In Phingoo, press **Plugins** and turn whisper on. See: the whisper card shows that version.
3. Load a workspace, open a new terminal in one of its sessions, and run:

   ```sh
   echo "$AI_WHISPER_ORIGIN"
   echo "phingoo:$PHINGOO_TERMINAL_SESSION_ID"
   ```

   See: the same `phingoo:<id>` line twice. An empty first line means whisper cannot record this terminal.

4. In that terminal, start your agent and ask it to start one auto-run from a spec and supervise it. This is the
   supervising terminal. Wait until the run is on its second turn, so there is an older turn to expand.

## In the overlay

1. Select a different session, so that the jump has somewhere to go.
2. Press **Insights**. See: the `insights ▸ dashboard` overlay.
3. Press **runs**. See: `1 run in flight or waiting on you` (more if you have other runs), and a row for your run under
   `in flight`, with its status, where it is, whose turn it is and who watches it. The footer says
   `live from whisper … refreshed Ns ago`.
4. Press the row. See: `‹ runs`, the run's name, a `go to <workspace> · <agent or terminal>` button, the facts
   `where it is`, `whose turn`, `watched by` and `resumes`, and one pane per agent. One pane is tagged `its turn`.
5. Watch the peek under `live session · last screen · read-only` while the agent works. See: its screen follows the
   agent's terminal within about 3 seconds, and `output Ns ago` starts over.
6. Under `timeline · newest first`, press an older turn (marked `▸`). See: it turns to `▾` and lists what happened in
   that turn. A long turn also offers `show earlier entries of this turn`.
7. Press the `go to …` button. See: the overlay closes, the supervising terminal's session is selected, and that
   terminal has the keyboard. Type a few characters to confirm, then delete them.

A button that ends in `(started it)` means whisper no longer has a supervisor terminal that Phingoo knows, and the jump
goes to the terminal that started the run.

## In the detached window

1. Select a different session again.
2. Press **Insights**, then **⧉ detach**. See: a window titled `Phingoo — insights` with a `⇱ reattach` button, and no
   overlay in the main window.
3. In that window, repeat steps 3 to 6 above.
4. Press the `go to …` button. See: the main window comes forward with the supervising terminal selected and focused.
   The detached window stays open.
