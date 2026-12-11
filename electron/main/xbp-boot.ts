import { XbpHostService } from "../../services/xbp/xbp-host-service.js";

type XbpHostServiceOptions = ConstructorParameters<typeof XbpHostService>[0];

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
 * This is the SOLE XbpHostService construction site in the main process:
 * index.ts supplies the options but must never call `new XbpHostService`.
 * The service is only constructed once the saved setting is on, so a profile
 * that never enables the bridge opens no LAN pairing listener (the listener
 * only opens inside XbpHostService.start()).
 */
export function createXbpBridgeController(deps: {
	options: Omit<XbpHostServiceOptions, "initialRelayBaseUrl">;
	getSaved: () => { enabled: boolean; relayBaseUrl: string };
	onError?: (phase: "start" | "stop", err: unknown) => void;
	createService?: (options: XbpHostServiceOptions) => XbpHostService;
}): XbpBridgeController {
	const createService =
		deps.createService ?? ((options) => new XbpHostService(options));
	let service: XbpHostService | null = null;
	let stopped = false;
	let generation = 0;
	let loop: Promise<void> | null = null;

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
				deps.onError?.("start", err);
			}
			return;
		}
		if (!service?.getStatus().enabled) return;
		try {
			await service.setEnabled(false);
		} catch (err) {
			deps.onError?.("stop", err);
			await service.closeResidualListener().catch(() => false);
		}
	}

	async function run(): Promise<void> {
		try {
			let seen: number;
			do {
				seen = generation;
				await pass();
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
				deps.onError?.("stop", err);
			}
		},
	};
}

/**
 * Legacy single-shot boot helper, still used by index.ts until it moves to
 * the controller. It is also a construction site; do not add callers.
 */
export async function createXbpHostIfEnabled(deps: {
	enabled: boolean;
	options: XbpHostServiceOptions;
	onStartError?: (err: unknown) => void;
}): Promise<XbpHostService | null> {
	if (!deps.enabled) return null;
	const service = new XbpHostService(deps.options);
	try {
		await service.setEnabled(true);
	} catch (err) {
		deps.onStartError?.(err);
	}
	return service;
}
