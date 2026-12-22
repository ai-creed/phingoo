import { useEffect, useRef, useState } from "react";
import { files } from "../../../lib/desktop-client";
import type {
	FileReadResult,
	FileReadFailure,
} from "../../../../shared/models/file-view";
import type { WorktreeSession } from "../../../../shared/models/worktree-session";
import { MarkdownBody } from "./MarkdownBody";
import {
	FileLoadingState,
	FileNotFoundState,
	type FileStateActions,
} from "./FileStates";

type PendingReveal = NonNullable<WorktreeSession["pendingReveal"]>;

type Props = FileStateActions & {
	workspaceId: string;
	worktreeId: string;
	relativePath: string;
	pendingReveal?: PendingReveal | null;
	onConsumePendingReveal?: () => void;
};

// The block holding the line, else the nearest block before it, else the first.
function blockForLine(root: HTMLElement, line: number): HTMLElement | null {
	const blocks = Array.from(
		root.querySelectorAll<HTMLElement>(".shell-md-body > [data-source-start]"),
	).map((el) => ({
		el,
		start: Number(el.dataset.sourceStart),
		end: Number(el.dataset.sourceEnd),
	}));
	if (blocks.length === 0) return null;
	const holding = blocks.find((b) => b.start <= line && line <= b.end);
	if (holding) return holding.el;
	const before = blocks.filter((b) => b.end < line);
	return (before.length > 0 ? before[before.length - 1] : blocks[0]).el;
}

export function MarkdownPreview({
	workspaceId,
	worktreeId,
	relativePath,
	onSearchFiles,
	onClose,
	pendingReveal,
	onConsumePendingReveal,
}: Props) {
	const identity = `${workspaceId}\u0000${worktreeId}\u0000${relativePath}`;
	// The result is reset in an effect, so for one render after a file change the
	// previous file's content would still look current.
	const [loaded, setLoaded] = useState<{
		identity: string;
		result: FileReadResult;
	} | null>(null);
	const scrollerRef = useRef<HTMLDivElement | null>(null);
	const handledRevealRef = useRef<PendingReveal | null>(null);

	useEffect(() => {
		let cancelled = false;
		setLoaded(null);
		files.read(workspaceId, worktreeId, relativePath).then((r) => {
			if (!cancelled) setLoaded({ identity, result: r });
		});
		return () => {
			cancelled = true;
		};
	}, [identity, workspaceId, worktreeId, relativePath]);

	const result = loaded?.identity === identity ? loaded.result : null;
	const rendered = result?.ok === true;

	useEffect(() => {
		if (!rendered || !pendingReveal) return;
		if (pendingReveal.relativePath !== relativePath) return;
		if (handledRevealRef.current === pendingReveal) return;
		const scroller = scrollerRef.current;
		if (!scroller) return;
		handledRevealRef.current = pendingReveal;
		if (pendingReveal.line === null) {
			scroller.scrollTop = 0;
		} else {
			blockForLine(scroller, pendingReveal.line)?.scrollIntoView({
				block: "center",
			});
		}
		onConsumePendingReveal?.();
	}, [rendered, pendingReveal, relativePath, onConsumePendingReveal]);

	if (result === null) return <FileLoadingState path={relativePath} />;
	if (!result.ok && result.reason.kind === "not-found")
		return (
			<FileNotFoundState
				path={relativePath}
				onSearchFiles={onSearchFiles}
				onClose={onClose}
			/>
		);
	if (!result.ok)
		return <p className="shell-error">{readFailureLabel(result.reason)}</p>;
	return (
		<div className="shell-md-preview" ref={scrollerRef}>
			<div className="shell-md-preview__body">
				<MarkdownBody content={result.view.content} />
			</div>
		</div>
	);
}

function readFailureLabel(reason: FileReadFailure): string {
	switch (reason.kind) {
		case "too-large":
			return "File too large to preview.";
		case "binary":
			return "Binary file — preview not available.";
		case "not-found":
			return "File not found.";
		case "permission-denied":
			return "Permission denied.";
		case "path-escape":
		case "read-failed":
			return "Couldn't load file contents.";
	}
}
