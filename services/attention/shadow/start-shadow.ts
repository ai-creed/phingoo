import { CaptureStore, removeExpiredCaptures } from "./capture-store.js";
import {
	type CaptureFolderOptions,
	resolveAttentionEvalConfig,
} from "./config.js";
import {
	AttentionShadowService,
	type RegistrationNotice,
	type ReportedEvent,
} from "./shadow-service.js";

/** `undefined` when nothing is to be captured; then nothing is left running. */
export function startAttentionShadow(
	o: CaptureFolderOptions & { home: string },
): AttentionShadowService | undefined {
	try {
		const config = resolveAttentionEvalConfig(o);
		const store = config && CaptureStore.open(config);
		if (store) return new AttentionShadowService({ store, home: o.home });
	} catch {
		// Not logged: nothing here is worth a failed start-up.
	}
	void removeExpiredCaptures(o);
	return undefined;
}

export function reportObserver(
	shadow: Pick<AttentionShadowService, "noteReportedEvent"> | undefined,
): ((event: ReportedEvent) => void) | undefined {
	return shadow && ((event) => shadow.noteReportedEvent(event));
}

/** `bridge` itself without a shadow. */
export function noteRegistrations<B extends RegistrationNotice>(
	bridge: { report(body: B): Promise<void> },
	shadow: Pick<AttentionShadowService, "registrationSent"> | undefined,
): { report(body: B): Promise<void> } {
	if (!shadow) return bridge;
	return {
		report(body) {
			const { worktreeId, terminalSessionId, provider, resumeCommand } = body;
			// Told before it is sent, since answers can come in another order.
			const taken = shadow.registrationSent({
				worktreeId,
				terminalSessionId,
				provider,
				resumeCommand,
			});
			const sent = bridge.report(body);
			// The caller handles a refusal; this branch only must not add one.
			void sent.then(taken).catch(() => {});
			return sent;
		},
	};
}

/**
 * On `will-quit`: the close gate can still cancel a quit at `before-quit`,
 * after which the app goes on.
 */
export function disposeOnQuit(
	app: { on(event: "will-quit", listener: () => void): unknown },
	shadow: Pick<AttentionShadowService, "dispose"> | undefined,
): void {
	if (shadow) app.on("will-quit", () => shadow.dispose());
}
