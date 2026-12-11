import { XbpHostService } from "../../services/xbp/xbp-host-service.js";

type XbpHostServiceOptions = ConstructorParameters<typeof XbpHostService>[0];

export type XbpBridgeErrorPhase = "start" | "stop" | "reconcile";

export type XbpBridgeController = {
	/** The service, once one has been created. Null on a profile that never enabled the bridge. */
	getService(): XbpHostService | null;
	/** Resolves after a pass that began after this call has finished. Never rejects. */
	reconcile(): Promise<void>;
	/** Forwards to the service when one exists; otherwise does nothing. */
	applyRelayBaseUrl(url: string): void;
	/** Shutdown: stops the service if one exists. Never rejects, never constructs. */
	stop(): Promise<void>;
};

/**
 * Reconciles the bridge service to the last saved setting, one pass at a time.
 * This is the only place in the main process that constructs XbpHostService:
 * index.ts supplies the options but must never call `new XbpHostService`.
 * The service is only constructed once the saved setting is on, so a profile
 * that never enables the bridge opens no LAN pairing listener (the listener
 * only opens inside XbpHostService.start()).
 */
export function createXbpBridgeController(deps: {
	options: Omit<XbpHostServiceOptions, "initialRelayBaseUrl">;
	getSaved: () => { enabled: boolean; relayBaseUrl: string };
	onError?: (phase: XbpBridgeErrorPhase, err: unknown) => void;
	createService?: (options: XbpHostServiceOptions) => XbpHostService;
}): XbpBridgeController {
	const createService =
		deps.createService ?? ((options) => new XbpHostService(options));
	let service: XbpHostService | null = null;
	let stopped = false;
	let generation = 0;
	let loop: Promise<void> | null = null;

	// A throwing error callback must not turn a handled failure into a rejection.
	function report(phase: XbpBridgeErrorPhase, err: unknown): void {
		try {
			deps.onError?.(phase, err);
		} catch {
			/* nothing left to report to */
		}
	}

	async function pass(): Promise<void> {
		if (stopped) return;
		const saved = deps.getSaved();
		if (saved.enabled) {
			try {
				if (service) {
					service.applyRelayBaseUrl(saved.relayBaseUrl);
				} else {
					service = createService({
						...deps.options,
						initialRelayBaseUrl: saved.relayBaseUrl,
					});
				}
				// A failed start leaves the service enabled, so the next pass for
				// the same saved value does not retry it.
				if (!service.getStatus().enabled) await service.setEnabled(true);
			} catch (err) {
				report("start", err);
			}
			return;
		}
		const current = service;
		if (!current) return;
		try {
			if (!current.getStatus().enabled) return;
			await current.setEnabled(false);
		} catch (err) {
			report("stop", err);
			await current.closeResidualListener().catch(() => false);
		}
	}

	async function run(): Promise<void> {
		try {
			let seen: number;
			do {
				seen = generation;
				try {
					await pass();
				} catch (err) {
					report("reconcile", err);
				}
			} while (seen !== generation);
		} finally {
			// Cleared in the same synchronous step as the last generation check,
			// so a reconcile() can never join a loop that has already decided to end.
			loop = null;
		}
	}

	function reconcile(): Promise<void> {
		generation += 1;
		loop ??= run();
		return loop;
	}

	return {
		getService: () => service,
		reconcile,
		applyRelayBaseUrl(url) {
			service?.applyRelayBaseUrl(url);
		},
		async stop() {
			stopped = true;
			await loop;
			try {
				await service?.stop();
			} catch (err) {
				report("stop", err);
			}
		},
	};
}
