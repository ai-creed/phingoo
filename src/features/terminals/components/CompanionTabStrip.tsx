import { Icon } from "@/components/ui/icon";
import type { ProcessSession } from "../../../../shared/models/process-session";
import type { WhisperWorktreeState } from "../../../../shared/models/ecosystem-plugin";
import { collabGlyphState } from "../logic/agent-launch";
import { ProviderLogo } from "./ProviderLogo";

type Props = {
	tabs: { process: ProcessSession; slotIndex: number }[];
	activeProcessId: string;
	whisperState?: WhisperWorktreeState;
	onSelect(processId: string): void;
	onRefit(processId: string): void;
	onRestart(process: ProcessSession): void;
	onClose(process: ProcessSession): void;
};

/** One tab per terminal while the viewer is open; actions apply to the active terminal. */
export function CompanionTabStrip({
	tabs,
	activeProcessId,
	whisperState,
	onSelect,
	onRefit,
	onRestart,
	onClose,
}: Props) {
	const active = tabs.find((tab) => tab.process.id === activeProcessId);
	return (
		<div className="shell-companion-strip">
			<div className="shell-companion-strip__tabs" role="tablist">
				{tabs.map(({ process, slotIndex }) => {
					const collab = collabGlyphState(process, whisperState);
					return (
						<button
							key={process.id}
							type="button"
							role="tab"
							className="shell-companion-tab"
							data-testid="companion-tab"
							aria-selected={process.id === activeProcessId}
							data-status={process.status}
							data-attention={process.attentionState}
							onClick={() => onSelect(process.id)}
						>
							<span
								className="shell-terminal-slot__badge"
								data-testid={`slot-badge-${slotIndex}`}
								data-attention={process.attentionState}
								data-status={process.status}
							/>
							{process.provider && process.provider !== "other" && (
								<ProviderLogo provider={process.provider} />
							)}
							{collab && (
								<span
									className="shell-terminal-slot__collab"
									title={
										collab.ready
											? `${collab.pairLabel} · ready for workflows`
											: collab.pairLabel
									}
								>
									<Icon name="link" />
								</span>
							)}
							<span className="shell-companion-tab__label">
								{process.label}
							</span>
						</button>
					);
				})}
			</div>
			{active && (
				<div className="shell-companion-strip__actions">
					<button
						type="button"
						aria-label="Refit terminal"
						title="Refit & scroll to bottom"
						onClick={() => onRefit(active.process.id)}
					>
						<Icon name="download" />
					</button>
					<button
						type="button"
						aria-label="Restart shell"
						title="Restart"
						onClick={() => onRestart(active.process)}
					>
						<Icon name="refresh" />
					</button>
					<button
						type="button"
						aria-label="Close shell"
						title="Close"
						onClick={() => onClose(active.process)}
					>
						<Icon name="close" />
					</button>
				</div>
			)}
		</div>
	);
}
