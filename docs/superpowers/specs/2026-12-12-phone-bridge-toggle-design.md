# Phone Bridge toggle in Settings — design

Status: approved 2026-12-12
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

The control writes through `window.phingoo.settings.write({ phoneBridge: { enabled } })` directly, not through `useSettings().update()`. `update()` applies the change optimistically and swallows a failed write; for a control that opens a network listener, the row must only show "on" once the value is saved. A failed write leaves the control unchanged and shows an error line in the section. While a write is in flight the control is disabled. After a successful write the control takes its value from the `settings:changed` broadcast, the same way the capability switches in `PhoneBridgePanel.tsx` do.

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

- The bridge is applied from the `settings:write` funnel in `electron/main/ipc.ts`, next to the existing `applyRelayBaseUrl` call: after `writeState` has saved, when the patch carries `phoneBridge.enabled`, the bridge is started or stopped to match the merged value. The applier does not write settings, so it cannot loop.
- The handler waits for the start or stop to finish before it returns and before it broadcasts `settings:changed`. A start or stop error is recorded on the service (`lastError`) and does not reject the settings write.
- Start and stop requests are applied one at a time, in order. Two quick toggles end in the state of the last one.
- `electron/main/xbp-boot.ts` stays the only place that constructs `XbpHostService`. It gains the ability to create the service after launch, with the same options `index.ts` passes today. `index.ts` still must not call `new XbpHostService`.
- The guarantee in that file is kept: while the setting is off, no LAN pairing listener is open. This holds on a fresh install, and again after the setting is turned off.
- Everything in `electron/main/index.ts` that uses the service must see one created after launch: `registerXbpIpc` and `getPhoneBridgeApplier` (getters today), and the push-wake watcher, the shutdown `stop()` and the `onStatusChange` callback (which close over the variable today). `onStatusChange` must not send an undefined status while the service is being created.
- A relay URL saved while the bridge was off is used when the bridge is next turned on: the service is created with the relay URL from the current settings, not the value read at launch. When one patch carries both `enabled` and `relayBaseUrl`, the relay URL is applied first.
- The applier acts only when the merged `enabled` value differs from the bridge's current state. A patch that repeats the current value does nothing.
- **Stop failure.** If stopping throws, the settings write still succeeds and the setting is saved as off. The applier makes a best effort to close the listener and logs the error. If the status still reports `listening: true` while the setting is off, the Settings section shows an error line saying the bridge could not be stopped and that quitting Phingoo closes it.
- No timeout is added for a start or stop that never settles.
- A different settings write that lands while a start is in flight may broadcast `enabled: true` before the bridge is listening. That is accepted; the dialog shows its loading or fault state until the status arrives.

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

## Acceptance criteria

"Fresh profile" below means default settings with a repository open and a session selected: the top bar that holds the "Phone Bridge" button only exists then (`MainColumnChrome.tsx`).

1. On a fresh profile, the Settings dialog shows a "Phone Bridge (preview)" section with one control that is off, and the help text above.
2. On a fresh profile the top-bar "Phone Bridge" button is absent and no bridge listener is open.
3. Turning the control on, without relaunching: the top-bar button appears, `window.phingoo.phoneBridge.status()` reports `enabled: true` and `listening: true`, and `settings.json` holds `phoneBridge.enabled: true`.
4. Turning the control off, without relaunching: the button disappears, status reports `enabled: false` and `listening: false`, the listener's port no longer accepts connections, and `settings.json` holds `phoneBridge.enabled: false`.
5. After criterion 3 and a relaunch, the bridge is listening and the button is shown. After criterion 4 and a relaunch, neither is.
6. A phone paired before the bridge is turned off is still reported as paired after it is turned on again, with no new pairing.
7. If the settings write fails, the control stays in its previous position, an error line is shown, and the bridge state does not change.
8. If the bridge fails to start, the settings write resolves, the setting is saved as on, the button is shown, and the dialog shows "Enabled — not listening".
9. Turning the control on and off in quick succession ends with the bridge in the state of the last change.
10. With the Phone Bridge dialog open, a change of the setting to off closes the dialog, and it stays closed when the setting is turned on again. (The Settings dialog is modal, so this is checked in a unit test by delivering a `settings:changed` broadcast.)
11. The Phone Bridge dialog header has no switch. `phoneBridge:setEnabled` no longer exists in the main process, the preload or the contracts.
12. The pairing step reads "Open Phingoo on your phone, on the same Wi-Fi network." No user-facing text in `src/` says "ai-xavier".
13. A profile whose `settings.json` already has `phoneBridge.enabled: true` launches with the bridge listening and the button shown, as before.
14. `XbpHostService` is constructed only in `electron/main/xbp-boot.ts`.
15. The changelog has the entry described above.

## Verification

- Unit tests, written first: the boot/controller module (create after launch, stop, ordering of quick toggles, start failure); the `settings:write` funnel (applies `enabled`, does not reject on a start failure, broadcasts after applying); the Settings section (off by default, direct write, failed write, disabled while in flight); the panel without its switch. Existing tests for the removed switch and channel are updated or removed, not left failing.
- Criteria 7 and 8 are covered by unit tests; criterion 6 by an integration test beside `tests/integration/xbp/host-service-forget.test.ts`. No new e2e failure seams are added for them.
- Existing test files are edited in place (`tests/unit/components/PhoneBridgePanel.test.tsx`, `tests/unit/settings/SettingsDialog.test.tsx`); tests for new files follow the AGENTS.md layout.
- The existing e2e case that drives the header switch ("idle → off → idle → scan → cancel" in `tests/e2e/phone-bridge.test.ts`) is rewritten to turn the bridge off and on through Settings, keeping the end state later cases rely on.
- E2E, added to the existing suite: on a fresh profile, turn the bridge on from Settings, check the button and a listening bridge, turn it off, check both are gone, relaunch and check the state held. The existing `tests/e2e/phone-bridge.test.ts` cases that seed `phoneBridge.enabled: true` before launch keep passing.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, and the full `pnpm test:e2e`.
- `tests/unit/models/legacy-name-scan.test.ts` still passes.

## Left to the builder

- The exact control in the Settings section (the dialog uses checkboxes today; the Phone Bridge dialog uses `Switch`). Match the Settings dialog.
- Whether the stopped service object is kept and reused or dropped and recreated on the next turn-on, as long as criteria 4, 6 and 14 hold.
- The name and shape of the applier that `ipc.ts` calls, and how `xbp-boot.ts` exposes create-after-launch.
- Whether the panel's "off" view is kept as a fallback for the moment between a status change and the dialog unmounting.
- Where the error line sits in the Settings section, its wording, and the class names for the help and error lines (the dialog has none today; add them in `src/styles/modules/dialogs.css`).
- Whether the e2e test for criterion 4 probes the port directly or relies on the status call.
