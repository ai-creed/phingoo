import { Icon, type IconName } from "@/components/ui/icon";
import type { ReviewMode } from "../../../../shared/models/worktree-session";
import { SubjectPicker, type SubjectPickerProps } from "./SubjectPicker";

export type ViewerHeaderProps = {
	mode: ReviewMode;
	changedCount: number;
	viewed: { reviewed: number; total: number };
	railPinned: boolean;
	presentation: "split" | "full" | "forced-full";
	diffLayout: "unified" | "side-by-side";
	subject: SubjectPickerProps;
	/** null: Files mode, no step buttons and no counter. */
	step: {
		position: number;
		total: number;
		canPrev: boolean;
		canNext: boolean;
	} | null;
	/** null hides the Viewed button. */
	fileViewed: boolean | null;
	/** False while the file's content has not loaded, so a click cannot be lost. */
	canToggleViewed?: boolean;
	canEdit: boolean;
	onMode(mode: ReviewMode): void;
	onToggleRail(): void;
	onToggleFull(): void;
	onClose(): void;
	onRefresh(): void;
	onStep(direction: 1 | -1): void;
	onDiffLayout(layout: "unified" | "side-by-side"): void;
	onToggleViewed(): void;
	onEdit(): void;
};

const MODES: { mode: ReviewMode; label: string; icon: IconName }[] = [
	{ mode: "files", label: "Files", icon: "file" },
	{ mode: "changes", label: "Changes", icon: "diff" },
	{ mode: "commits", label: "Commits", icon: "git-commit" },
];

export function ViewerHeader(props: ViewerHeaderProps) {
	const { mode, step } = props;
	const isFull = props.presentation !== "split";
	const stepNoun = mode === "commits" ? "commit" : "file";
	const railLabel = mode === "commits" ? "List" : "Tree";
	const fullLabel = isFull ? "Exit full" : "Full";
	const viewedLabel = props.fileViewed ? "Viewed" : "Mark viewed";

	return (
		<div
			className="shell-viewer-header"
			data-mode={mode}
			data-presentation={props.presentation}
		>
			<div className="shell-viewer-header__row">
				<div
					className="shell-viewer-header__tabs"
					role="tablist"
					aria-label="Viewer mode"
					onKeyDown={(event) => {
						if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
						const from = MODES.findIndex(
							({ mode: tabMode }) =>
								`viewer-mode-${tabMode}` ===
								(event.target as HTMLElement).dataset.testid,
						);
						if (from < 0) return;
						event.preventDefault();
						const step = event.key === "ArrowRight" ? 1 : -1;
						const target = MODES[(from + step + MODES.length) % MODES.length];
						event.currentTarget
							.querySelector<HTMLElement>(
								`[data-testid="viewer-mode-${target.mode}"]`,
							)
							?.focus();
						props.onMode(target.mode);
					}}
				>
					{MODES.map(({ mode: tabMode, label, icon }) => {
						const name =
							tabMode === "changes" ? `${label} ${props.changedCount}` : label;
						return (
							<button
								key={tabMode}
								type="button"
								role="tab"
								tabIndex={mode === tabMode ? 0 : -1}
								aria-selected={mode === tabMode}
								aria-label={name}
								title={name}
								className="shell-viewer-header__tab"
								data-testid={`viewer-mode-${tabMode}`}
								onClick={() => props.onMode(tabMode)}
							>
								<Icon name={icon} />
								<span className="shell-viewer-header__label">{label}</span>
								{tabMode === "changes" ? (
									<>
										{" "}
										<span className="shell-viewer-header__count">
											{props.changedCount}
										</span>
									</>
								) : null}
							</button>
						);
					})}
				</div>
				{mode === "changes" ? (
					<span
						className="shell-viewer-header__progress"
						data-testid="viewer-progress"
						title={`${props.viewed.reviewed}/${props.viewed.total} viewed`}
					>
						{props.viewed.reviewed}/{props.viewed.total}
						<span className="shell-viewer-header__progress-word"> viewed</span>
					</span>
				) : null}
				<span className="shell-viewer-header__spacer" />
				<button
					type="button"
					className="shell-viewer-header__button"
					data-testid="viewer-rail-toggle"
					aria-pressed={props.railPinned}
					aria-label={railLabel}
					title={railLabel}
					onClick={props.onToggleRail}
				>
					<Icon name={mode === "commits" ? "list" : "file-tree"} />
					<span className="shell-viewer-header__label">{railLabel}</span>
				</button>
				<button
					type="button"
					className="shell-viewer-header__button"
					data-testid="viewer-refresh"
					aria-label="Refresh"
					title="Refresh"
					onClick={props.onRefresh}
				>
					<Icon name="refresh" />
				</button>
				<button
					type="button"
					className="shell-viewer-header__button"
					data-testid="viewer-full-toggle"
					aria-label={fullLabel}
					title={fullLabel}
					aria-pressed={isFull}
					disabled={props.presentation === "forced-full"}
					onClick={props.onToggleFull}
				>
					<Icon name="expand" />
					<span className="shell-viewer-header__label">Full</span>
				</button>
				<button
					type="button"
					className="shell-viewer-header__button"
					aria-label="Close viewer"
					title="Close viewer"
					onClick={props.onClose}
				>
					<Icon name="close" />
				</button>
			</div>
			<div className="shell-viewer-header__row">
				{step ? (
					<>
						<button
							type="button"
							className="shell-viewer-header__button"
							data-testid="viewer-step-prev"
							aria-label={`Previous ${stepNoun}`}
							title={`Previous ${stepNoun}`}
							disabled={!step.canPrev}
							onClick={() => props.onStep(-1)}
						>
							<Icon name="arrow-up" />
						</button>
						<button
							type="button"
							className="shell-viewer-header__button"
							data-testid="viewer-step-next"
							aria-label={`Next ${stepNoun}`}
							title={`Next ${stepNoun}`}
							disabled={!step.canNext}
							onClick={() => props.onStep(1)}
						>
							<Icon name="arrow-down" />
						</button>
					</>
				) : null}
				<SubjectPicker {...props.subject} />
				{step ? (
					<span
						className="shell-viewer-header__counter"
						data-testid="viewer-step-counter"
					>
						{step.position}/{step.total}
					</span>
				) : null}
				{mode === "changes" ? (
					<>
						<div
							className="shell-viewer-header__segment"
							role="group"
							aria-label="Diff layout"
						>
							<button
								type="button"
								className="shell-viewer-header__button"
								data-testid="viewer-diff-unified"
								aria-label="Unified"
								title="Unified"
								aria-pressed={props.diffLayout === "unified"}
								onClick={() => props.onDiffLayout("unified")}
							>
								<Icon name="list" />
								<span className="shell-viewer-header__label">Unified</span>
							</button>
							<button
								type="button"
								className="shell-viewer-header__button"
								data-testid="viewer-diff-side"
								aria-label="Side by side"
								title="Side by side"
								aria-pressed={props.diffLayout === "side-by-side"}
								onClick={() => props.onDiffLayout("side-by-side")}
							>
								<Icon name="table-columns" />
								<span className="shell-viewer-header__label">Side by side</span>
							</button>
						</div>
						{props.fileViewed === null ? null : (
							<button
								type="button"
								className="shell-viewer-header__button"
								aria-label={viewedLabel}
								title={viewedLabel}
								aria-pressed={props.fileViewed}
								disabled={props.canToggleViewed === false}
								onClick={props.onToggleViewed}
							>
								<Icon name={props.fileViewed ? "check" : "eye"} />
								<span className="shell-viewer-header__label">
									{viewedLabel}
								</span>
							</button>
						)}
					</>
				) : null}
				{mode === "files" && props.canEdit ? (
					<button
						type="button"
						className="shell-viewer-header__button"
						onClick={props.onEdit}
					>
						<Icon name="edit" />
						<span>Edit</span>
					</button>
				) : null}
			</div>
		</div>
	);
}
