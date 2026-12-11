# Phone Bridge toggle in Settings — design

Status: approved 2026-12-12 · revised 2026-12-12 after spec review rounds 1–3 (failed-write safety, snapshot ordering, port and relaunch checks, stop-failure termination, leftover-listener safety and fault)
Canonical copy: `~/.ai-pref-nsync/local-docs/phingoo/specs/2026-12-12-phone-bridge-toggle-design.md` · Repo mirror: this file.

## Goal and why

A user can turn the Phone Bridge on and off from the Settings dialog, with no file editing.

Today a fresh install can never reach the Phone Bridge. `phoneBridge.enabled` defaults to `false` (`shared/models/persisted-settings.ts`). While it is false, the top-bar button (`PhoneBridgeEntryButton`) and the dialog (`PhoneBridgeDialogGate`) render nothing, and the only on-switch is inside that dialog. The flag is also read once at launch: `createXbpHostIfEnabled` (`electron/main/xbp-boot.ts`) returns `null` when it is false, so nothing can start the bridge until the app is relaunched with an edited `settings.json`. An outside tester hit this on 2026-12-06.

The phone app is invite-only for now (two testers). So the feature must be findable by someone who was told about it and out of sight for everyone else.

## Non-goals

- A link to the phone app's store page. It comes later, when the phone app is public. The Settings row should have room for it; nothing is added now.
- Changing the default. The bridge stays off on a fresh install.
- Changing pairing, capabilities, the relay field, push wake, or the XBP protocol. `docs/shared/XBP-PROTOCOL.md` is not touched.
- Renaming `xavier` identifiers in XBP code or packages. They are intentional.
- A second setting for "shown but not listening".

## Behavior

### Settings dialog

`src/features/settings/components/SettingsDialog.tsx` gets a new section, after the existing ones:

- Section title: **Phone Bridge (preview)**
- One on/off control, labelled "enable phone bridge", reflecting `settings.phoneBridge.enabled`.
- One line of help text under it: "Lets a paired phone follow your agent sessions. The phone app is invite-only for now."

The control uses the dialog's existing row and control style.

The control writes through `window.phingoo.settings.write({ phoneBridge: { enabled } })` directly, not through `useSettings().update()`. `update()` applies the change optimistically and swallows a failed write; for a control that opens a network listener, the row must only show "on" once the value is saved. A failed write leaves the control unchanged and shows an error line in the section; the failed value is also discarded in the main process (see "Settings writes and snapshots"), so no later write can save it. While a write is in flight the control is disabled. After a successful write the control takes its value from the `settings:changed` broadcast, the same way the capability switches in `PhoneBridgePanel.tsx` do.

### What the setting does

`phoneBridge.enabled` is the one switch for the bridge.

| Setting | Bridge service | Network listener | Top-bar "Phone Bridge" button | Phone Bridge dialog |
|---|---|---|---|---|
| off | not running | none | hidden | not mounted |
| on | running | open | shown | available |

- **Takes effect at once.** Turning the setting on in a running app starts the bridge and shows the button without a restart. Turning it off stops the bridge, closes the listener and hides the button.
- **Survives a relaunch.** The app starts in the state the setting says.
- **Pairing is kept.** Turning the bridge off does not unpair the phone or delete its identity or keys. After turning it back on, a previously paired phone is still paired. "Unpair" in the dialog remains the only way to remove a pairing.
- **No confirmation** when turning it off, including when a phone is connected.
- **Start failure.** If the bridge cannot start (for example the port is taken or safe storage is unavailable), the setting stays on, the settings write still succeeds, the button is shown, and the dialog shows its existing "Enabled — not listening" state with the error.
- **Dialog open while turned off.** If the Phone Bridge dialog is open when the setting goes off, it closes, because the gate unmounts it. Reopening is possible only after turning the setting on.

### Main process

- The bridge is applied from the `settings:write` funnel in `electron/main/ipc.ts`, next to the existing `applyRelayBaseUrl` call: after `writeState` has saved, when the patch carries `phoneBridge.enabled`, the handler asks the bridge applier to reconcile. The applier does not write settings, so it cannot loop.
- **The applier reconciles to the saved value, not to the caller's value.** Each pass reads the latest saved `phoneBridge.enabled` when it begins and starts or stops the bridge to match. Passes run one at a time. When a pass ends, another one runs only if the saved value is now different from the value that pass read. The loop ends when a pass has run for the latest saved value; it does not wait for the bridge to match. **Each saved value gets one attempt**: a start or stop that fails is not retried by the applier (see "Start failure" above and "Stop failure" below). Two quick toggles therefore end in the state of the last saved one, whatever order their handlers resume in.
- A handler whose patch carries `phoneBridge.enabled` returns, and broadcasts, only after a pass that began after its own save has finished. A start or stop error is recorded on the service (`lastError`) and does not reject the settings write. A pass never throws to the handler, and a failed pass does not block later passes.
- A settings write that does not carry `phoneBridge.enabled` never waits for the bridge.
- `electron/main/xbp-boot.ts` stays the only place that constructs `XbpHostService`. It gains the ability to create the service after launch, with the same options `index.ts` passes today. `index.ts` still must not call `new XbpHostService`.
- The guarantee in that file is kept: while the setting is off, no LAN pairing listener is open. This holds on a fresh install, and again after the setting is turned off. The one exception is a listener the operating system refuses to close ("Stop failure" below); it is inert, reported in the status, and flagged in Settings.
- Everything in `electron/main/index.ts` that uses the service must see one created after launch: `registerXbpIpc` and `getPhoneBridgeApplier` (getters today), and the push-wake watcher, the shutdown `stop()` and the `onStatusChange` callback (which close over the variable today). `onStatusChange` must not send an undefined status while the service is being created.
- A relay URL saved while the bridge was off is used when the bridge is next turned on: the service is created with the relay URL from the current settings, not the value read at launch. When one patch carries both `enabled` and `relayBaseUrl`, the relay URL is applied first.
- A pass acts only when the saved `enabled` value differs from the bridge's current state. A patch that repeats the current value does nothing.
- **Stop failure.** If stopping throws, the settings write still succeeds and the setting is saved as off. The pass then ends in a defined state and is not repeated:
  - `XbpHostService.stop()` changes so that a throwing `lan.close()` no longer aborts it. Today it leaves `enabled: true` and skips the rest of the teardown (`services/xbp/xbp-host-service.ts`). It must finish every other teardown step, end with `enabled: false`, record the error in `lastError`, and keep its reference to a listener it could not close so that `listening` stays truthful.
  - After the failed stop, the applier makes one more attempt to close the listener and logs the error. It does not try again for the same saved value.
  - **Status.** `PhoneBridgeStatus` (`shared/contracts/commands.ts`) gains one boolean, `residualListener`: true while a listener that the bridge failed to close is still open. `listening` keeps its meaning, "a socket is open", so it is also true then. After a failed stop the status is `enabled: false`, `lastError` set, and `listening: true` with `residualListener: true` only if the socket is really still open. The bridge now counts as off for the "differs from the bridge's current state" rule above, so the pass has matched the saved value and the handler returns and broadcasts.
  - **A leftover listener is inert.** It must not reach any torn-down or live bridge state. Today the inbound frame callback calls `this.pairingHost!.handle(frame)` and `this.lan!.transport.send(...)` with non-null assertions, and `stop()` clears `pairingHost`, so a frame arriving on a leftover listener would throw. `stop()` must switch frame handling off *before* it tries to close the listener, and the callback itself must drop a frame when the bridge is not enabled or its pairing host is gone, without asserting. A dropped frame gets no reply, starts no pairing, reaches no peer session, acting, PTY or push-token handler, writes nothing, and emits no status change. Where the transport allows it, connections to a leftover listener are closed as they arrive.
  - If `residualListener` is true while the setting is off, the Settings section shows an error line saying the bridge could not be stopped and that quitting Phingoo closes it. The top-bar button stays hidden, because the setting is off.
  - **Turning on again.** The pass first tries once more to close the leftover listener. If that works, `residualListener` goes false and the bridge starts normally (an ordinary start failure from there is the "Start failure" case). If it still cannot be closed, no new listener is opened and the leftover one stays inert. The setting stays on and the write succeeds. The status is `enabled: true`, `listening: true`, `residualListener: true`, `lastError` set. This also ends the pass.
  - **What the user sees then.** This is not the "Enabled — not listening" state, because a socket is open. The Phone Bridge dialog shows a separate fault view, chosen whenever the status has `enabled: true` and `residualListener: true`, ahead of every other view: warning dot, header text "Enabled — restart needed", the error, and the hint "Phone Bridge could not restart because its previous listener did not close. Quit and reopen Phingoo." No pairing or paired content is shown in it. The existing "Enabled — not listening" view and its retry hint stay for ordinary start failures (`listening: false`).
- No timeout is added for a start or stop that never settles. Only writes that carry `phoneBridge.enabled` wait behind it.
- A different settings write that lands while a start is in flight may broadcast `enabled: true` before the bridge is listening. That is accepted, because the value is saved; the dialog shows its loading or fault state until the status arrives. The opposite — a snapshot older than one already sent — cannot happen (next section).

### Settings writes and snapshots

These rules apply to every settings write, not only the bridge's. They close two gaps in today's code that this feature would otherwise expose.

**A failed write changes nothing.** Today `SettingsService.writeState` (`services/settings/settings-service.ts`) merges the patch into its in-memory `current` before saving and does not undo that when the save fails. A failed "enable" would then ride along with the next successful write of any other setting: saved as on, broadcast as on, never applied to the bridge, and started at the next launch. The service changes so that:

- Writes are saved one at a time, in call order (as today).
- Each write merges its patch into the last *saved* state when its turn comes, not when it is called.
- The in-memory state advances only after the save succeeds. A failed save leaves it untouched and rejects that write only.
- The `settings:write` handler does nothing after a rejected write: no applier, no broadcast.

**Snapshots sent to the renderer are never stale.** Today each handler broadcasts and returns its own merged snapshot. Once a handler waits for the bridge, an older snapshot can be sent after a newer one. The rule becomes:

- The service exposes the last saved state synchronously.
- Every `settings:changed` broadcast, and the value `settings:write` returns, is the last saved state read at the moment of sending, not the snapshot the handler merged earlier. The handler broadcasts and returns in the same synchronous step.
- All broadcast sites use one helper for this: the `settings:write` funnel and `broadcastSettingsChanged` in `electron/main/index.ts` (used by the usage settings bridge).
- Result: broadcasts arrive in an order where each one is at least as new as the one before, and every successful write is followed by a broadcast that includes it.

**The renderer converges on the last broadcast.** `SettingsProvider` (`src/app/hooks/use-settings.tsx`) ignores broadcasts while one of its own `update()` writes is in flight, and the Settings control's direct write is not counted there. A bridge broadcast that arrives in that window is dropped today, and if the `update()` write then fails nothing replaces it. The provider changes so that:

- A broadcast that arrives while writes are in flight is remembered instead of dropped (only the newest one).
- When the last in-flight write settles, the provider adopts the snapshot that arrived last since the window opened, whether that is the remembered broadcast or the latest-issued write's result. Arrival order is enough, because the main process never sends an older snapshot after a newer one. If the latest-issued write failed, its optimistic patch is re-applied on top, which keeps today's "keep the optimistic value for this session" behaviour.
- Outside such a window, a broadcast is adopted at once, as today.

With these three rules, after any interleaving of bridge writes and other settings writes settles, `settings.json`, the bridge and the renderer's settings agree.

### Phone Bridge dialog

- The switch in the dialog header (`aria-label="Enable phone bridge"`, `PhoneBridgePanel.tsx`) is removed. The header keeps its status dot and status text.
- The `phoneBridge:setEnabled` IPC channel, its preload method (`window.phingoo.phoneBridge.setEnabled`) and its contract entry are removed. The setting is the only way to start or stop the bridge.
- The fault view's hint "Toggle the bridge off and on to retry." becomes "Turn Phone Bridge off and on in Settings to retry." Off then on restarts the bridge, so this is the retry path.
- If the panel's "off" view is kept, its text becomes "The bridge is off. Turn it on in Settings."
- App resets its Phone Bridge dialog open state to closed when the setting goes off, so the dialog does not reopen by itself when the bridge is turned on again.
- The header switch in the UI gallery copy (`src/app/UiGallery.tsx`) is removed too, and the `phone-bridge-*` visual baselines are regenerated.
- The pairing step text "Open ai-xavier on the same Wi-Fi network." becomes "Open Phingoo on your phone, on the same Wi-Fi network." The same text in `src/app/UiGallery.tsx` changes with it.

### Existing users

The two testers already have `phoneBridge.enabled: true` in `settings.json`. They see the same button and the same running bridge as before, and the new Settings control shows "on".

### Changelog

One entry under `## [Unreleased]` → `### Added`: the Phone Bridge can be turned on in Settings; it is a preview and the phone app is invite-only.

## Decision log

| # | Decision | Options considered | Choice | Reason |
| --- | --- | --- | --- | --- |
| 1 | Where the on-switch lives | A: a row in the Settings dialog. B: always show the top-bar button and opt in inside the dialog. C: an app-menu item. Rejected: command palette only (no room to explain "invite-only"); documented file edit (the problem being fixed); environment variable (worse for a Dock launch). | A | The user's choice. Discreet for most users, a normal place to point two testers at, and it does not have to move at public launch. |
| 2 | One switch or two | A: one saved switch that is the bridge. B: Settings shows the feature, a second saved switch in the dialog controls listening. Rejected: keep the dialog switch unsaved (it turns back on at next launch); keep it as a second control for the same setting (turning it off would close the dialog it sits in). | A | The user's choice. A network listener has exactly one switch. |
| 3 | Store link | Add now; add later. | Later | The user's choice: "probably a link later to show the phone app in app store". |
| 4 | Row wording and help text | — | As in Behavior | My call. |
| 5 | Takes effect without a restart | Apply live; require a relaunch. | Apply live | My call. A switch that needs a relaunch would look broken, and the listener guarantee needs "off" to be immediate. |
| 6 | Pairing kept across off and on | Keep; clear on off. | Keep | My call. Off is a pause, not a reset; "Unpair" already exists. |
| 7 | No confirmation on turning off | Confirm when a phone is connected; never confirm. | Never | My call. One click turns it back on. |
| 8 | Start failure keeps the setting on | Keep on and show the fault; revert the setting. | Keep on | My call. It matches how a failed start at launch behaves today, and the user sees why in the dialog. |
| 9 | Write the setting directly, not through `update()` | Optimistic `update()`; direct `settings.write`. | Direct | My call. Same reasoning the capability switches in `PhoneBridgePanel.tsx` already document. |
| 10 | Remove the `phoneBridge:setEnabled` channel | Remove; keep unused. | Remove | My call. Leaving it would keep an unsaved way to start the listener. |
| 12 | Builder-check clarifications: retry wording, stop failure, relay URL at creation, no timeout, dialog open state reset, gallery switch, test placement | — | As in Behavior and Verification | My call, after a fresh reader listed what a builder would have to guess. |
| 11 | Pairing text names Phingoo | — | "Open Phingoo on your phone, on the same Wi-Fi network." | My call. The phone app calls itself Phingoo. |
| 13 | How a failed settings write is kept from leaking | A: fix `SettingsService` so in-memory state advances only after a successful save. B: roll back in the `settings:write` handler. C: reconcile the bridge on every write. | A | Review round 1 finding. The leak is in the service, and it has other callers (usage bridge, insights) that B would miss. C would start the listener from a value the user saw rejected. |
| 14 | How bridge state, saved state and renderer state are kept in step | A: applier reconciles to the latest saved value; every snapshot sent is the latest saved state; the provider keeps the newest broadcast. B: one queue for save, apply and broadcast across all settings writes. C: a revision number on every snapshot. | A | Review round 1 finding. B would stall every settings write behind a bridge start that never settles (no timeout is added). C changes the `settings:changed` and `settings:write` payload for every consumer. |
| 16 | What a failed stop ends in | A: one attempt, then a defined "off with error" state; `stop()` finishes its teardown and reports `enabled: false`. B: retry until the listener closes. C: leave the service `enabled: true` and treat it as a mismatch. | A | Review round 2 finding. B never returns when the close keeps failing, so the write never settles. C leaves a half torn-down service that the next turn-on would skip as "already on". |
| 17 | Leftover listener: inbound frames and the re-enable fault | Frames: drop them (inert) vs. keep serving. Fault: reuse "Enabled — not listening" vs. a separate view driven by a new `residualListener` status flag vs. redefining `listening` as "serving". | Drop; separate view and flag | Review round 3 finding. Serving on a listener the user turned off breaks the off guarantee, and the current callback would throw. "Not listening" would be false while a socket is open, and redefining `listening` would hide that open socket from the Settings warning. |
| 15 | Port and relaunch checks in e2e | Status call only; real connection attempt. Relaunch after disable only; after enable and after disable. | Real connection; both relaunches | Review round 1 finding. `listening` in the status is derived from the service's own reference, so it cannot prove the socket closed, and a profile seeded as enabled does not test an in-app enable surviving a relaunch. |

## Acceptance criteria

"Fresh profile" below means default settings with a repository open and a session selected: the top bar that holds the "Phone Bridge" button only exists then (`MainColumnChrome.tsx`).

1. On a fresh profile, the Settings dialog shows a "Phone Bridge (preview)" section with one control that is off, and the help text above.
2. On a fresh profile the top-bar "Phone Bridge" button is absent and no bridge listener is open.
3. Turning the control on, without relaunching: the top-bar button appears, `window.phingoo.phoneBridge.status()` reports `enabled: true` and `listening: true`, and `settings.json` holds `phoneBridge.enabled: true`.
4. Turning the control off, without relaunching: the button disappears, status reports `enabled: false` and `listening: false`, a new connection to the address and port the listener had is refused, and `settings.json` holds `phoneBridge.enabled: false`.
5. After criterion 3 and a relaunch, the bridge is listening and the button is shown. After criterion 4 and a relaunch, neither is.
6. A phone paired before the bridge is turned off is still reported as paired after it is turned on again, with no new pairing.
7. If the settings write fails, the control stays in its previous position, an error line is shown, and the bridge state does not change. A later successful write of a different setting does not save, broadcast or apply the failed change: `settings.json` and every snapshot still hold the previous `phoneBridge.enabled`, and a relaunch starts in that previous state.
8. If the bridge fails to start (and no leftover listener is involved; see 16), the settings write resolves, the setting is saved as on, the button is shown, and the dialog shows "Enabled — not listening".
9. Turning the control on and off in quick succession ends with the bridge, `settings.json` and the renderer's settings all in the state of the last change. This holds when a write of a different setting lands in between, and whatever order the start, stop and saves finish in. No snapshot sent to the renderer is older than one sent before it.
10. With the Phone Bridge dialog open, a change of the setting to off closes the dialog, and it stays closed when the setting is turned on again. (The Settings dialog is modal, so this is checked in a unit test by delivering a `settings:changed` broadcast.)
11. The Phone Bridge dialog header has no switch. `phoneBridge:setEnabled` no longer exists in the main process, the preload or the contracts.
12. The pairing step reads "Open Phingoo on your phone, on the same Wi-Fi network." No user-facing text in `src/` says "ai-xavier".
13. A profile whose `settings.json` already has `phoneBridge.enabled: true` launches with the bridge listening and the button shown, as before.
14. `XbpHostService` is constructed only in `electron/main/xbp-boot.ts`.
15. The changelog has the entry described above.
16. If stopping the bridge fails, and keeps failing: the settings write resolves, `settings.json` holds `phoneBridge.enabled: false`, the broadcast carries `false`, the button is hidden, status reports `enabled: false`, `listening: true`, `residualListener: true` with the error, and the Settings section shows the could-not-stop line. The applier makes no further stop attempts for that change. A frame sent to the leftover listener is dropped: nothing throws, no reply is sent, and no pairing, action or status change results. Turning the bridge on afterwards settles with the setting saved as on, status `enabled: true`, `listening: true`, `residualListener: true`, and the dialog showing "Enabled — restart needed", not "Enabled — not listening". Turning it off again also settles.

## Verification

- Unit tests, written first: the boot/controller module (create after launch, stop, reconciling to the latest saved value, start failure); the `settings:write` funnel (applies `enabled`, does not reject on a start failure, broadcasts after applying, broadcasts and returns the last saved state); the Settings section (off by default, direct write, failed write, disabled while in flight); the panel without its switch. Existing tests for the removed switch and channel are updated or removed, not left failing.
- `SettingsService` tests, in `tests/unit/services/settings/settings-service.test.ts`, using the service's injectable file-system adapter to fail one save: the failed write rejects; the last saved state is unchanged; a following write of another setting saves a file without the failed change; a write issued while the failing one is still pending does not include it either.
- **Failed-write regression (criterion 7)**, in `tests/unit/electron/ipc.test.ts`, with the real `SettingsService` on a temporary directory and the registered `settings:write` handler: an enable whose save fails rejects with no applier call and no broadcast; then a successful write of an unrelated setting returns and broadcasts `phoneBridge.enabled: false`, makes no applier call, and leaves `settings.json` with `enabled: false`; a new `SettingsService` reading that file reports `false`.
- **Interleaving regression (criteria 3 and 9)**, in the same file, with the real `SettingsService`, the real applier and a fake bridge whose start and stop are promises the test resolves by hand. At least these two orders:
  1. Enable is saved and its start is held open; disable is saved; an unrelated write is saved and returns without waiting; the start is released, then the stop. Expected: the bridge ends stopped, `settings.json` holds `enabled: false` and the unrelated value, every broadcast after the disable was saved carries `enabled: false`, and the last broadcast equals the file.
  2. The same with enable last (off → on while a stop is held open). Expected: the bridge ends started, and file and last broadcast hold `enabled: true`.
- **Renderer convergence**, in `tests/unit/app/use-settings.test.tsx`: while an `update()` write is in flight, deliver a `settings:changed` broadcast with a changed `phoneBridge.enabled`; then (a) resolve the write and (b), in a second case, reject it. In both, the provider ends with the broadcast's `phoneBridge.enabled`; in (b) the failed optimistic value is still shown.
- **Stop-failure regression (criterion 16)**, with a bridge whose listener close always throws:
  - Controller test: a disable pass settles; stop is attempted once and the extra close once, with no further attempts after waiting; status is `enabled: false`, `lastError` set, `listening: true`, `residualListener: true`. Then an enable is saved: a new pass runs, tries the leftover close once, opens no new listener, and settles with `enabled: true`, `listening: true`, `residualListener: true` and the error. Then a disable is saved: it settles too. The queue is never wedged. A second case lets the leftover close succeed on the re-enable: `residualListener` goes false and the bridge starts normally.
  - `settings:write` test in `tests/unit/electron/ipc.test.ts`: the disable handler resolves and broadcasts `phoneBridge.enabled: false`; a following unrelated write and a following enable both resolve.
  - `XbpHostService` test beside the existing host-service tests: `stop()` with a throwing `lan.close()` finishes the other teardown steps, ends with `enabled: false`, sets `lastError`, and reports `listening: true` and `residualListener: true`.
  - Leftover-listener frame test, same place: after that failed stop, deliver an inbound frame through the listener's transport (a pairing frame, and a frame from the previously paired peer). Nothing throws or rejects; the transport's `send` is not called; the pairing state in the status is unchanged; the acting, PTY and push-token handlers passed to the service are not called; no status change is emitted. Repeat after the failed re-enable.
  - Settings section test: status `residualListener: true` with the setting off shows the could-not-stop line.
  - Panel test in `tests/unit/components/PhoneBridgePanel.test.tsx`: status `enabled: true`, `listening: true`, `residualListener: true` shows "Enabled — restart needed" with the quit hint and no pairing content, also when `paired` is true; status `enabled: true`, `listening: false` still shows "Enabled — not listening".
- Criteria 7, 8 and 16 are covered by the unit tests above; criterion 6 by an integration test beside `tests/integration/xbp/host-service-forget.test.ts`. No new e2e failure seams are added for them.
- Existing test files are edited in place (`tests/unit/components/PhoneBridgePanel.test.tsx`, `tests/unit/settings/SettingsDialog.test.tsx`); tests for new files follow the AGENTS.md layout.
- The existing e2e case that drives the header switch ("idle → off → idle → scan → cancel" in `tests/e2e/phone-bridge.test.ts`) is rewritten to turn the bridge off and on through Settings, keeping the end state later cases rely on.
- E2E, added to the existing suite as one new case on a fresh profile, in this order:
  1. Turn the bridge on from Settings. Check the button, `status()` reporting `enabled` and `listening`, and `settings.json`. Record the `addr` and `port` from `status()` and check that a TCP connection to them from the test process succeeds.
  2. Relaunch with the same user data directory (the relay case in `tests/e2e/phone-bridge.test.ts` already does this). Check the button is shown and the bridge is listening, and record `addr` and `port` again.
  3. Turn the bridge off from Settings. Check the button is gone, `status()` reports `enabled: false` and `listening: false`, `settings.json` holds `false`, and a TCP connection to the recorded `addr` and `port` now fails (connection refused, polled briefly to allow the close to finish). The status call alone is not accepted as proof.
  4. Relaunch again. Check no button and no listening bridge.
- The existing `tests/e2e/phone-bridge.test.ts` cases that seed `phoneBridge.enabled: true` before launch keep passing.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, and the full `pnpm test:e2e`.
- `tests/unit/models/legacy-name-scan.test.ts` still passes.

## Left to the builder

- The exact control in the Settings section (the dialog uses checkboxes today; the Phone Bridge dialog uses `Switch`). Match the Settings dialog.
- Whether the stopped service object is kept and reused or dropped and recreated on the next turn-on, as long as criteria 4, 6 and 14 hold.
- The name and shape of the applier that `ipc.ts` calls, and how `xbp-boot.ts` exposes create-after-launch.
- Whether the panel's "off" view is kept as a fallback for the moment between a status change and the dialog unmounting.
- Where the error line sits in the Settings section, its wording, and the class names for the help and error lines (the dialog has none today; add them in `src/styles/modules/dialogs.css`).
- The names of the service's "last saved state" getter and of the shared broadcast helper, and how the provider stores the remembered broadcast.
