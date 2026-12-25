import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";
import type { PhingooDesktopApi } from "../../../shared/contracts/commands";
import {
	DEFAULT_PERSISTED_SETTINGS,
	type PersistedSettingsV1,
	type SettingsPatch,
} from "../../../shared/models/persisted-settings";
import {
	readPersistedFontSize,
	STORAGE_KEY as TERMINAL_FONT_SIZE_STORAGE_KEY,
} from "../../features/terminals/hooks/use-terminal-font-size";

function bridge(): PhingooDesktopApi | undefined {
	return window.phingoo as PhingooDesktopApi | undefined;
}

/** Synchronous initial value — provided by the preload's sendSync read. */
export function initialSettings(): PersistedSettingsV1 {
	return bridge()?.settings?.initial ?? DEFAULT_PERSISTED_SETTINGS;
}

type SettingsContextValue = {
	settings: PersistedSettingsV1;
	update: (patch: SettingsPatch) => Promise<void>;
};

const SettingsContext = createContext<SettingsContextValue | null>(null);

export function SettingsProvider({ children }: { children: ReactNode }) {
	const [settings, setSettings] =
		useState<PersistedSettingsV1>(initialSettings);

	// Number of settings.write calls still in flight from this provider.
	// While > 0, no arriving snapshot is applied, so an optimistic patch is not
	// rewound mid-flight; the snapshot that arrived last is adopted once the
	// count returns to zero.
	const pendingWritesRef = useRef(0);
	// Monotonic issue-id per write. It only decides whose failure counts: the
	// patch of the latest-issued write is re-applied if that write failed, and
	// an older write's failure is dropped.
	const writeSeqRef = useRef(0);
	// The main process sends every snapshot as the last saved state at send
	// time, so the snapshot that arrives last is the newest. While writes are
	// pending, each arriving snapshot (a broadcast or a write result) replaces
	// this one; it is adopted when the pending count returns to zero.
	const lastArrivedRef = useRef<PersistedSettingsV1 | null>(null);
	// Patch of the latest-issued write if it failed, re-applied on top of the
	// adopted snapshot so the optimistic value survives for this session.
	const latestFailedPatchRef = useRef<SettingsPatch | null>(null);

	useEffect(() => {
		return bridge()?.events?.onSettingsChanged?.((next) => {
			if (pendingWritesRef.current > 0) {
				lastArrivedRef.current = next;
				return;
			}
			setSettings(next);
		});
	}, []);

	// One-time legacy font-size migration (spec §3.3): on the first launch after
	// upgrading to persisted settings, push the localStorage value through so
	// the settings file matches what the user already sees.
	//
	// This keys off the preload's synchronous `settings.initialFirstRun` flag
	// (captured once, alongside `settings.initial`, from the same sendSync
	// settings:readSync call) rather than the async `settings.read()` result:
	// that same sendSync call is the ONLY point that can ever observe
	// firstRun: true, because it seeds the settings file as a side effect
	// before any async read() could run — so `read().firstRun` is always false
	// by the time renderer code can call it.
	useEffect(() => {
		if (!bridge()?.settings?.initialFirstRun) return;
		if (localStorage.getItem(TERMINAL_FONT_SIZE_STORAGE_KEY) == null) return;
		void bridge()
			?.settings?.write({ terminalFontSize: readPersistedFontSize() })
			.then((merged) => setSettings(merged))
			.catch(() => {});
		// Run once on mount only — this is a one-time migration.
	}, []);

	const applyPatchLocally = useCallback(
		(prev: PersistedSettingsV1, patch: SettingsPatch): PersistedSettingsV1 => ({
			...prev,
			...patch,
			usageTelemetry: {
				...prev.usageTelemetry,
				...(patch.usageTelemetry ?? {}),
				insights: {
					...prev.usageTelemetry.insights,
					...(patch.usageTelemetry?.insights ?? {}),
				},
			},
			phoneBridge: { ...prev.phoneBridge, ...(patch.phoneBridge ?? {}) },
			terminalConfirm: {
				...prev.terminalConfirm,
				...(patch.terminalConfirm ?? {}),
			},
			companionViewer: {
				...prev.companionViewer,
				...(patch.companionViewer ?? {}),
			},
			attention: { ...prev.attention, ...(patch.attention ?? {}) },
			version: 1,
		}),
		[],
	);

	const update = useCallback(
		async (patch: SettingsPatch) => {
			const api = bridge();
			if (!api?.settings) return;
			setSettings((prev) => applyPatchLocally(prev, patch));
			const seq = ++writeSeqRef.current;
			pendingWritesRef.current += 1;
			try {
				lastArrivedRef.current = await api.settings.write(patch);
				if (seq === writeSeqRef.current) latestFailedPatchRef.current = null;
			} catch {
				// Persist failed — keep the optimistic value for this session.
				if (seq === writeSeqRef.current) latestFailedPatchRef.current = patch;
			}
			pendingWritesRef.current -= 1;
			if (pendingWritesRef.current > 0) return;

			const arrived = lastArrivedRef.current;
			const failedPatch = latestFailedPatchRef.current;
			lastArrivedRef.current = null;
			latestFailedPatchRef.current = null;
			if (arrived === null) return;
			setSettings(
				failedPatch === null
					? arrived
					: applyPatchLocally(arrived, failedPatch),
			);
		},
		[applyPatchLocally],
	);

	const value = useMemo(() => ({ settings, update }), [settings, update]);
	return (
		<SettingsContext.Provider value={value}>
			{children}
		</SettingsContext.Provider>
	);
}

export function useSettings(): SettingsContextValue {
	const ctx = useContext(SettingsContext);
	if (!ctx) throw new Error("useSettings must be used inside SettingsProvider");
	return ctx;
}
