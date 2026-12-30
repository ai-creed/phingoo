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

type Options = CaptureFolderOptions & { home: string };

/** The logger and registration bridge outlive individual capture sessions. */
export class AttentionEvaluation {
	current: AttentionShadowService | undefined;
	private closing?: Promise<void>;
	private requested = false;

	constructor(private readonly options: Options) {}

	async setEnabled(enabled: boolean | undefined): Promise<void> {
		if (enabled === false) {
			if (!this.current) void removeExpiredCaptures(this.options);
			this.dispose();
			return this.closing;
		}
		this.requested = true;
		if (this.closing) await this.closing;
		if (!this.requested) return;
		this.current ??= startAttentionShadow({ ...this.options, enabled });
	}

	noteReportedEvent(event: ReportedEvent) {
		this.current?.noteReportedEvent(event);
	}

	registrationSent(notice: RegistrationNotice) {
		return this.current?.registrationSent(notice) ?? (() => {});
	}

	dispose() {
		this.requested = false;
		if (!this.current) return;
		this.closing = this.current.dispose();
		this.current = undefined;
	}
}

/** `undefined` when nothing is to be captured; then nothing is left running. */
export function startAttentionShadow(
	o: Options & { enabled?: boolean },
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
	shadow: { dispose(): void } | undefined,
): void {
	if (shadow) app.on("will-quit", () => shadow.dispose());
}
