import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type { ReviewComment } from "../../../../shared/models/review-comment";
import { commentEdits } from "../logic/comment-edits";
import type { ThreadActions } from "../logic/inline-thread-mount";
import { watchThreadFocus } from "../logic/thread-focus";

type Props = {
	comment: ReviewComment;
	onSave: (body: string) => Promise<boolean>;
	onToggleAddressed: () => void;
	onDelete: () => void;
	onEditEnd: () => void;
	onMeasureChange: () => void;
	onRegisterActions?: (actions: ThreadActions | null) => void;
};

export function InlineCommentThread({
	comment,
	onSave,
	onToggleAddressed,
	onDelete,
	onEditEnd,
	onMeasureChange,
	onRegisterActions,
}: Props) {
	const draft = useSyncExternalStore(commentEdits.subscribe, () =>
		commentEdits.get(comment.id),
	);
	const editing = draft !== null;
	const [expanded, setExpanded] = useState(
		comment.status === "open" || editing,
	);
	const [saving, setSaving] = useState(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const fieldRef = useRef<HTMLTextAreaElement>(null);
	const [editPresses, setEditPresses] = useState(0);
	const pressEdit = useCallback(() => {
		if (commentEdits.get(comment.id) === null) {
			commentEdits.set(comment, comment.body);
		}
		setEditPresses((count) => count + 1);
	}, [comment]);

	// Only then: an edit that comes back with its thread finds the operator, or a
	// jump, somewhere else.
	useLayoutEffect(() => {
		if (editPresses > 0) fieldRef.current?.focus();
	}, [editPresses]);

	const save = async () => {
		if (saving || !draft?.trim()) return;
		setSaving(true);
		const endIfSaved = commentEdits.whenSaved(comment.id);
		const mayMoveFocus = watchThreadFocus();
		try {
			if (!(await onSave(draft.trim()))) return;
			// At once, so that the focus is not found in a field about to go away.
			const hasEnded = flushSync(endIfSaved);
			if (hasEnded && mayMoveFocus()) onEditEnd();
		} finally {
			setSaving(false);
		}
	};

	useLayoutEffect(() => {
		onMeasureChange();
	}, [editing, expanded, comment.status, comment.body, onMeasureChange]);

	useEffect(() => {
		if (comment.status === "open") setExpanded(true);
	}, [comment.status, comment.id]);

	useEffect(() => {
		onRegisterActions?.({
			openEdit: () => {
				if (comment.status === "open") pressEdit();
			},
		});
		return () => onRegisterActions?.(null);
	}, [comment.status, pressEdit, onRegisterActions]);

	if (comment.status === "addressed" && !expanded) {
		return (
			<div
				ref={rootRef}
				className="shell-inline-thread"
				data-state="addressed-strip"
			>
				<button
					type="button"
					className="shell-inline-thread__strip"
					aria-label="Expand addressed comment"
					onClick={() => setExpanded(true)}
				>
					<span aria-hidden="true">✓</span>
					<span>
						L{comment.startLine}
						{comment.startLine !== comment.endLine ? `–${comment.endLine}` : ""}
					</span>
					<span className="shell-inline-thread__strip-body">
						{firstLine(comment.body)}
					</span>
				</button>
				<button
					type="button"
					aria-label="Reopen comment"
					className="shell-inline-thread__icon-btn"
					onClick={onToggleAddressed}
				>
					↺
				</button>
			</div>
		);
	}

	if (editing) {
		return (
			<div ref={rootRef} className="shell-inline-thread" data-state="editing">
				<textarea
					ref={fieldRef}
					className="shell-inline-thread__textarea"
					value={draft}
					onChange={(e) => commentEdits.set(comment, e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.shiftKey) {
							e.preventDefault();
							void save();
						} else if (e.key === "Escape") {
							e.preventDefault();
							if (
								draft === comment.body ||
								window.confirm("Discard changes to this comment?")
							) {
								commentEdits.end(comment.id);
								onEditEnd();
							}
						}
					}}
				/>
				<div className="shell-inline-thread__actions">
					<button
						type="button"
						onClick={() => {
							commentEdits.end(comment.id);
							onEditEnd();
						}}
					>
						Cancel
					</button>
					<button
						type="button"
						disabled={saving || draft.trim().length === 0}
						onClick={() => void save()}
					>
						Save
					</button>
				</div>
			</div>
		);
	}

	const isAddressed = comment.status === "addressed";

	return (
		<div
			ref={rootRef}
			className="shell-inline-thread"
			data-state={isAddressed ? "addressed-expanded" : "open"}
		>
			<header className="shell-inline-thread__header">
				<span>
					L{comment.startLine}
					{comment.startLine !== comment.endLine ? `–${comment.endLine}` : ""}
				</span>
				<span
					className="shell-inline-thread__status"
					data-status={comment.status}
				>
					{isAddressed ? "addressed" : "open"}
				</span>
				<span className="shell-inline-thread__time">
					{relativeTime(comment.createdAt)}
				</span>
			</header>
			<p className="shell-inline-thread__body">{comment.body}</p>
			<footer className="shell-inline-thread__actions">
				<button
					type="button"
					aria-label={isAddressed ? "Reopen comment" : "Address comment"}
					onClick={onToggleAddressed}
				>
					{isAddressed ? "↺ Reopen" : "✓ Address"}
				</button>
				<button type="button" aria-label="Edit comment" onClick={pressEdit}>
					Edit
				</button>
				<button type="button" aria-label="Delete comment" onClick={onDelete}>
					Delete
				</button>
			</footer>
		</div>
	);
}

function firstLine(s: string): string {
	const i = s.indexOf("\n");
	return i === -1 ? s : s.slice(0, i);
}

function relativeTime(iso: string): string {
	const diffMs = Date.now() - Date.parse(iso);
	if (Number.isNaN(diffMs) || diffMs < 0) return "";
	const m = Math.floor(diffMs / 60000);
	if (m < 1) return "just now";
	if (m < 60) return `${m}m ago`;
	const h = Math.floor(m / 60);
	if (h < 24) return `${h}h ago`;
	return `${Math.floor(h / 24)}d ago`;
}
