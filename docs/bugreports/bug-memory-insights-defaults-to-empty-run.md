# Bug Report: Insights → memory shows "no memory samples yet" while capture is working

**Date:** 2026-12-06
**Reporter:** Vu Phan
**Status:** Open — cause located, needs fix
**Severity:** Medium (the memory view looks broken on open; the data is there but hidden)
**Reproducibility:** Consistent on a machine where the e2e suite or other short app launches have run since the live app started.

## Summary

Opening Insights → Dashboard → **memory** in the running app shows:

- the run picker set to `sun 6 dec 09:32 · 0m`
- the chart area reading **"no memory samples yet"**
- findings reading "no findings this run · heap trend, orphan and count checks passing"

The live app at that moment had been running since 2026-12-04 19:00 and had written a memory sample less than a minute before (11:35). The view opened on a different, empty run.

## Steps to Reproduce

1. Run the app normally (insights capture on) for a while so it records memory samples.
2. While it is running, launch the app again briefly against the same userData folder and quit it. Running the e2e suite does this many times, and so does a short `pnpm dev` session.
3. In the long-running app, open Insights → Dashboard → memory.

## Expected Result

Opening the memory view shows the run of the app that is displaying it (the live run): its memory chart, its awake time and its findings. Short launches that never captured a sample do not take over the default view, and running the e2e suite never adds runs to the developer's own insights store.

## Actual Result

The view opens on the most recently *launched* run, a short empty one, and shows "no memory samples yet" and a run length of `0m`.

## Evidence

From `~/Library/Application Support/ai-14all/insights/insights.db` (read-only queries, 2026-12-06 11:35):

- `app.memory` rows: latest at 11:35:21, all under `app_run_id` `51bdf225-…` (first event 2026-12-04 19:00). Capture is working.
- The run shown in the picker, `8d27c600-…`, has exactly two rows, both at 09:32:24: an `app.memory.run-end` (`{"v":1}`) and an app-focus `{"reason":"quit"}`. It has no samples.
- Of 785 runs with memory observations, **784 have only a run-end marker and no samples**. Their run-end counts by day: 434 on Dec 2, 225 on Dec 4, 95 on Dec 5, 29 on Dec 6. This matches e2e suite runs.

## Cause

1. **Default run is the newest launch, not the live run.** `memoryRuns()` (`services/insights/memory/memory-queries.ts:405-438`) returns every run with any memory observation, sorted by `launchedAt` descending. `use-memory-view-data.ts:107-112` picks `runs[0]` when nothing is selected. Any later launch, even one that stored nothing but a run-end marker, wins over the run the window belongs to.
2. **Runs with no samples are listed at all.** `readRunKeys()` (`memory-queries.ts:257-271`) counts the `app.memory.run-end` marker as a memory observation, so a launch that quit before its first sample becomes a selectable run with `0m` and no points.
3. **Most of those empty runs come from e2e launches writing into the real store.** The insights worker opens `<userData>/insights/insights.db` (`electron/main/services/insights-worker.ts:98,118`). Only 22 of 49 e2e files set `AI14ALL_USER_DATA_PATH`; the rest launch the app against the developer's real userData, so every one of those launches adds a run (and possibly focus/uptime rows) to the real insights store.

## Expected fix (for the fixer to confirm)

- The memory view defaults to the **current process's run** (the live `appRunId`), falling back to the newest run *with samples* when the live run has none yet.
- Runs with no samples (no `app.memory` and no `app.memory.agg`) are not offered in the run picker, or are clearly marked empty. Pick one and justify it.
- e2e launches must not write to the real userData insights store. Either every e2e launch gets an isolated userData folder (shared fixture), or insights capture stays off under `AI14ALL_E2E=1` unless a test opts in. Pick the smaller change that keeps the existing insights e2e tests meaningful.
- Cleaning the 784 empty runs already in users' stores: say whether the fix hides them (enough) or prunes them. No destructive migration without a test.

## Tests to add

- Unit: `memoryRuns` / the view's default selection with a live run plus a newer run that has only a run-end marker → the live run is selected.
- Unit: a run with only `app.memory.run-end` is excluded (or marked empty) in the run list.
- E2E: the memory tab opens with a chart, not "no memory samples yet", after a sample has been captured (existing insights e2e may be extended).
- Guard: a test or CI check that fails if an e2e launch uses the real userData folder.
