import { useEffect, useRef, useState } from "react";
import type { PhoneBridgeStatus } from "../../../../shared/contracts/commands";
import { useSettings } from "../../../app/hooks/use-settings";

const WRITE_FAILED = "Could not save this setting. Try again.";
const COULD_NOT_STOP =
	"Phone Bridge could not be stopped. Quit Phingoo to close it.";

export function PhoneBridgeSettingsSection() {
	const { settings } = useSettings();
	const enabled = settings.phoneBridge.enabled;
	const [status, setStatus] = useState<PhoneBridgeStatus | null>(null);
	const [busy, setBusy] = useState(false);
	const [writeError, setWriteError] = useState(false);
	const mounted = useRef(true);

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	useEffect(() => {
		const bridge = window.phingoo.phoneBridge;
		let stale = false;
		bridge
			.status()
			.then((s) => {
				if (!stale && s) setStatus(s);
			})
			.catch(() => {});
		const unsubscribe = bridge.onStatusChanged(setStatus);
		return () => {
			stale = true;
			unsubscribe();
		};
	}, []);

	async function onToggle(next: boolean) {
		setBusy(true);
		setWriteError(false);
		try {
			await window.phingoo.settings.write({ phoneBridge: { enabled: next } });
		} catch {
			if (mounted.current) setWriteError(true);
		} finally {
			if (mounted.current) setBusy(false);
		}
	}

	const errorText = writeError
		? WRITE_FAILED
		: !enabled && status?.residualListener
			? COULD_NOT_STOP
			: null;

	return (
		<section className="settings-dialog__section">
			<h3 className="settings-dialog__section-title">Phone Bridge (preview)</h3>
			<div className="settings-dialog__row">
				<label className="settings-dialog__checkbox-label">
					<input
						type="checkbox"
						checked={enabled}
						disabled={busy}
						onChange={(e) => void onToggle(e.target.checked)}
					/>
					enable phone bridge
				</label>
			</div>
			<p className="settings-dialog__help">
				Lets a paired phone follow your agent sessions. The phone app is
				invite-only for now.
			</p>
			{errorText ? (
				<p className="settings-dialog__error" role="alert">
					{errorText}
				</p>
			) : null}
		</section>
	);
}
