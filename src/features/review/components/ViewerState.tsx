export type ViewerStateProps = {
	tone?: "error";
	title: string;
	lines: string[];
	actions?: { label: string; onClick(): void }[];
};

/** Centred empty, loading and failure copy for the viewer body. */
export function ViewerState({ tone, title, lines, actions }: ViewerStateProps) {
	return (
		<div className="shell-viewer-state" data-testid="viewer-state">
			<p className="shell-viewer-state__title" data-tone={tone}>
				{title}
			</p>
			{lines.map((line, index) => (
				<p key={index} className="shell-viewer-state__line">
					{line}
				</p>
			))}
			{actions && actions.length > 0 ? (
				<div className="shell-viewer-state__actions">
					{actions.map((action) => (
						<button
							key={action.label}
							type="button"
							className="shell-viewer-header__button"
							onClick={action.onClick}
						>
							{action.label}
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}
