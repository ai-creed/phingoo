import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import type { GitChangeStatus } from "../../../../shared/models/git-change";

export type SubjectPickerProps =
	| {
			kind: "changes";
			current: string | null;
			items: { path: string; status: GitChangeStatus; viewed: boolean }[];
			onPick(path: string): void;
	  }
	| {
			kind: "commits";
			current: string | null;
			items: { sha: string; shortSha: string; subject: string }[];
			onPick(sha: string): void;
	  }
	| { kind: "files"; current: string | null; onOpenOverlay(): void };

type Row = { id: string; node: React.ReactNode };

function pathText(path: string) {
	// direction: rtl keeps the end of the path visible; <bdi> keeps the
	// characters themselves in reading order.
	return (
		<span className="shell-viewer-picker__text" data-truncate="start">
			<bdi>{path}</bdi>
		</span>
	);
}

function rowsOf(props: SubjectPickerProps): Row[] {
	if (props.kind === "changes") {
		return props.items.map((item) => ({
			id: item.path,
			node: (
				<>
					<span className="shell-viewer-picker__status">{item.status}</span>
					{pathText(item.path)}
					{item.viewed ? (
						<span
							className="shell-viewer-picker__viewed"
							data-testid="viewer-viewed-mark"
						>
							<Icon name="check" />
						</span>
					) : null}
				</>
			),
		}));
	}
	if (props.kind === "commits") {
		return props.items.map((item) => ({
			id: item.sha,
			node: (
				<>
					<span className="shell-viewer-picker__status">{item.shortSha}</span>
					<span className="shell-viewer-picker__text" data-truncate="end">
						{item.subject}
					</span>
				</>
			),
		}));
	}
	return [];
}

export function SubjectPicker(props: SubjectPickerProps) {
	const [open, setOpen] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const currentRef = useRef<HTMLButtonElement>(null);
	const buttonRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		if (open) currentRef.current?.scrollIntoView?.({ block: "nearest" });
	}, [open]);

	useEffect(() => {
		if (!open) return;
		const onPointerDown = (event: MouseEvent) => {
			if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
		};
		document.addEventListener("mousedown", onPointerDown);
		return () => document.removeEventListener("mousedown", onPointerDown);
	}, [open]);

	const truncate = props.kind === "commits" ? "end" : "start";
	const currentCommit =
		props.kind === "commits"
			? props.items.find((item) => item.sha === props.current)
			: undefined;
	const placeholder = props.kind === "commits" && !currentCommit;
	const label = currentCommit
		? `${currentCommit.shortSha} ${currentCommit.subject}`
		: placeholder
			? "Select a commit"
			: (props.current ?? "");
	const rows = rowsOf(props);
	const caption =
		props.kind === "changes"
			? `${rows.length} changed ${rows.length === 1 ? "file" : "files"}`
			: `${rows.length} ${rows.length === 1 ? "commit" : "commits"}`;

	// The focused row unmounts with the list; without this focus falls to
	// <body>, which drops the viewer's focus and switches the terminal dim off.
	const closeToButton = () => {
		setOpen(false);
		buttonRef.current?.focus();
	};

	const pick = (id: string) => {
		if (props.kind === "files") return;
		props.onPick(id);
		closeToButton();
	};

	return (
		<div
			ref={rootRef}
			className="shell-viewer-picker"
			onKeyDown={(event) => {
				if (open && event.key === "Escape") {
					event.stopPropagation();
					closeToButton();
				}
			}}
		>
			<button
				type="button"
				ref={buttonRef}
				className="shell-viewer-picker__label"
				data-testid="viewer-subject"
				data-truncate={truncate}
				data-placeholder={placeholder ? "true" : undefined}
				aria-haspopup={props.kind === "files" ? undefined : "listbox"}
				aria-expanded={props.kind === "files" ? undefined : open}
				title={label}
				onClick={() => {
					if (props.kind === "files") props.onOpenOverlay();
					else setOpen((value) => !value);
				}}
			>
				{truncate === "start" ? <bdi>{label}</bdi> : label}
			</button>
			{open && props.kind !== "files" ? (
				<div className="shell-viewer-picker__dropdown">
					<div
						className="shell-viewer-picker__caption"
						data-testid="viewer-subject-caption"
					>
						{caption}
					</div>
					<div
						className="shell-viewer-picker__list"
						role="listbox"
						aria-label={props.kind === "changes" ? "Changed files" : "Commits"}
						data-testid="viewer-subject-list"
					>
						{rows.map((row) => {
							const isCurrent = row.id === props.current;
							return (
								<button
									key={row.id}
									ref={isCurrent ? currentRef : undefined}
									type="button"
									role="option"
									aria-selected={isCurrent}
									aria-current={isCurrent ? "true" : undefined}
									className="shell-viewer-picker__row"
									onClick={() => pick(row.id)}
								>
									{row.node}
								</button>
							);
						})}
					</div>
				</div>
			) : null}
		</div>
	);
}
