import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GitDiff } from "../../../../shared/models/git-diff";
import type { GitChange } from "../../../../shared/models/git-change";
import type { GitCommitDetail } from "../../../../shared/models/git-commit-review";
import type { Worktree } from "../../../../shared/models/worktree";
import type { WorktreeSession } from "../../../../shared/models/worktree-session";
import type {
	ReviewComment,
	ReviewCommentSource,
} from "../../../../shared/models/review-comment";
import type {
	DiffLoadState,
	ReviewLoadState,
} from "../../../app/hooks/review-load-state";
import type { WorkspaceAction } from "../../workspace/logic/workspace-state";
import type { ResolvedTheme } from "../../../lib/use-theme";
import type { NewCommentDraft } from "../../../app/components/ReviewArea";
import { CommitDiffStack } from "../../git/components/CommitDiffStack";
import { DiffViewer } from "../../viewer/components/DiffViewer";
import { FileViewer } from "../../viewer/components/FileViewer";
import type { InlineEditorHandle } from "../../viewer/components/InlineEditor";
import { InlineMountsBridge } from "./InlineMountsBridge";
import { ViewerState } from "./ViewerState";
import { guardSubjectChange } from "../logic/guard-subject-change";
import { filterForInlineMount } from "../logic/inline-mount-filter";
import { pickHunkLine } from "../logic/hunk-reveal";
import {
	scrollToLineRange,
	installAddAffordances,
} from "../logic/diff-editor-decorations";
import { installSelectionPill } from "../logic/inline-comment-widgets";
import { installCommentKeyBindings } from "../logic/comment-key-bindings";
import { useToast } from "../../ui/toast/use-toast";
import type { DiffEditorRegistry } from "../logic/diff-editor-registry";
import type { useReviewComments } from "../hooks/use-review-comments";
import type { ThreadActions } from "../logic/inline-thread-mount";
import { watchThreadFocus } from "../logic/thread-focus";

type ReviewState = ReturnType<typeof useReviewComments>;

type Props = {
	activeWorktree: Worktree;
	activeSession: WorktreeSession | null;
	activeWorkspaceId: string | null;
	diffState: DiffLoadState;
	commitDetailState: ReviewLoadState<GitCommitDetail>;
	changes: GitChange[];
	sideBySide: boolean;
	onSearchFiles: () => void;
	onClose: () => void;
	reviewState: ReviewState;
	registry: DiffEditorRegistry;
	resolvedTheme: ResolvedTheme;
	hideAddressed: boolean;
	currentFilePath: string | null;
	addingDraft: NewCommentDraft | null;
	setAddingDraft: (next: NewCommentDraft | null) => void;
	updateAddingDraftBody: (body: string) => void;
	bumpRefreshKey: () => void;
	refreshKey?: number;
	dispatch: (action: WorkspaceAction) => void;
	inlineEditorRef: React.RefObject<InlineEditorHandle | null>;
	focusedThreadId: string | null;
	onFocusedThreadChange: (id: string | null) => void;
	/**
	 * Reports the modified-model content of a diff editor as it mounts so the
	 * reviewed-files hook can hash it. Lets commit-mode files (which never flow
	 * through `diffState`) get a current hash once viewed, resetting their marker.
	 */
	onFileContent?: (path: string, content: string) => void;
};

/**
 * Center column of the review surface: the inline-comment mount bridge plus the
 * viewer-selection ladder (commit diff stack / inline file editor / working-tree
 * diff / empty state). Owns the diff-editor mount handlers, the selection pill
 * and comment key bindings, the inline-thread navigation, and the new-comment
 * draft lifecycle. The shared `diffEditorRegistry` is created by the host and
 * passed down via `registry` so the host's file/diff keyboard shortcuts can read
 * it; focus changes are reported up via `onFocusedThreadChange` so the host can
 * keep the grid's `data-focused-thread-id` attribute in sync.
 */
export function DiffViewerPane(props: Props): React.ReactElement {
	const {
		activeWorktree,
		activeSession,
		activeWorkspaceId,
		diffState,
		commitDetailState,
		changes,
		sideBySide,
		onSearchFiles,
		onClose,
		reviewState,
		registry,
		resolvedTheme,
		hideAddressed,
		currentFilePath,
		addingDraft,
		setAddingDraft,
		updateAddingDraftBody,
		bumpRefreshKey,
		refreshKey,
		dispatch,
		inlineEditorRef,
		focusedThreadId,
		onFocusedThreadChange,
		onFileContent,
	} = props;

	const toast = useToast();

	const pendingDiffReveal = activeSession?.pendingDiffReveal ?? null;
	// A terminal-originated reveal keeps focus in the terminal.
	const terminalRevealPending = pendingDiffReveal !== null;

	// The registry is invisible to React, so a computed diff is mirrored here to
	// let the reveal effect run once the editor has something to reveal.
	const [diffComputed, setDiffComputed] = useState<{
		path: string;
		seq: number;
	} | null>(null);
	const diffSeqRef = useRef(0);

	const focusHostEditor = useCallback(
		(filePath: string | null) => {
			if (!filePath || terminalRevealPending) return;
			registry.get(filePath)?.getModifiedEditor().focus();
		},
		[registry, terminalRevealPending],
	);

	const ensureFileFocused = useCallback(
		(filePath: string) => {
			if (activeSession?.reviewMode === "commits") {
				if (activeSession.selectedCommitFilePath !== filePath) {
					dispatch({
						type: "session/selectCommitFile",
						worktreeId: activeWorktree.id,
						relativePath: filePath,
					});
				}
			} else {
				if (activeSession?.selectedChangedFilePath !== filePath) {
					dispatch({
						type: "session/selectChangedFile",
						worktreeId: activeWorktree.id,
						relativePath: filePath,
					});
				}
			}
		},
		[activeWorktree, activeSession, dispatch],
	);

	const draftJustOpenedRef = useRef(false);
	const startDraft = useCallback(
		(
			arg: Pick<
				NewCommentDraft,
				"filePath" | "startLine" | "endLine" | "snippet"
			>,
		) => {
			if (
				addingDraft &&
				addingDraft.body.trim().length > 0 &&
				(addingDraft.filePath !== arg.filePath ||
					addingDraft.startLine !== arg.startLine ||
					addingDraft.endLine !== arg.endLine)
			) {
				const ok = window.confirm(
					"You have an unsaved comment draft. Discard it and start a new one?",
				);
				if (!ok) return;
			}
			const source: ReviewCommentSource =
				activeSession?.reviewMode === "commits" ? "commit" : "working-tree";
			const commitSha =
				activeSession?.reviewMode === "commits"
					? (activeSession?.selectedCommitSha ?? null)
					: null;
			draftJustOpenedRef.current = true;
			setAddingDraft({ ...arg, body: "", source, commitSha });
		},
		[addingDraft, setAddingDraft, activeSession],
	);

	const inlineComments = useMemo(() => {
		const commitSha =
			activeSession?.reviewMode === "commits"
				? (activeSession?.selectedCommitSha ?? null)
				: null;
		const { inline } = filterForInlineMount(reviewState.comments, {
			reviewMode: activeSession?.reviewMode ?? "files",
			filePath: currentFilePath,
			commitSha,
		});
		return hideAddressed
			? inline.filter((c) => c.status !== "addressed")
			: inline;
	}, [reviewState.comments, activeSession, currentFilePath, hideAddressed]);

	const navigateThread = useCallback(
		(dir: 1 | -1) => {
			const threadsForFile = inlineComments;
			if (threadsForFile.length === 0) return;
			const sorted = [...threadsForFile].sort(
				(a, b) => a.startLine - b.startLine,
			);
			const idx = sorted.findIndex((c) => c.id === focusedThreadId);
			const nextIdx =
				idx === -1
					? dir > 0
						? 0
						: sorted.length - 1
					: (idx + dir + sorted.length) % sorted.length;
			const target = sorted[nextIdx];
			onFocusedThreadChange(target.id);
			const editor = registry.get(target.filePath);
			if (editor) scrollToLineRange(editor, target);
		},
		[inlineComments, focusedThreadId, registry, onFocusedThreadChange],
	);

	const pillsRef = useRef(
		new Map<string, ReturnType<typeof installSelectionPill>>(),
	);

	// Mount-time registry of per-comment imperative actions (currently just
	// `openEdit`), keyed by comment id and populated by InlineCommentThread via
	// InlineMountsBridge → useInlineThreadMounts. Lets keyboard handlers below
	// (e.g. `editFocused`) drive a mounted thread without a separate global
	// registry — see inline-thread-mount.ts's `ThreadActions`.
	const threadActionsRef = useRef(new Map<string, ThreadActions>());

	// Stable refs so key-binding handlers (registered once at editor-mount time)
	// always delegate to the latest versions without needing re-registration.
	const startDraftRef = useRef<typeof startDraft>(null!);
	const navigateThreadRef = useRef<(dir: 1 | -1) => void>(null!);
	const focusedThreadIdRef = useRef<string | null>(null);
	const reviewStateRef = useRef<ReviewState>(null!);
	const pendingUndoRef = useRef<{
		toastId: string;
		snapshot: ReviewComment;
	} | null>(null);

	useEffect(() => {
		startDraftRef.current = startDraft;
	}, [startDraft]);
	useEffect(() => {
		navigateThreadRef.current = navigateThread;
	}, [navigateThread]);
	useEffect(() => {
		focusedThreadIdRef.current = focusedThreadId;
	}, [focusedThreadId]);
	useEffect(() => {
		reviewStateRef.current = reviewState;
	}, [reviewState]);

	const handleDiffEditorMount = useCallback(
		(filePath: string, editor: Parameters<typeof installAddAffordances>[0]) => {
			registry.register(filePath, editor);

			const value = editor.getModifiedEditor?.().getModel?.()?.getValue?.();
			if (value !== undefined) onFileContent?.(filePath, value);

			const disposeAdd = installAddAffordances(editor, {
				filePath,
				onEnsureFileFocused: ensureFileFocused,
				onAddSingleLine: ({ filePath: fp, line, snippet }) =>
					startDraftRef.current({
						filePath: fp,
						startLine: line,
						endLine: line,
						snippet,
					}),
				onSelectionChange: () => {
					// selection-pill widget handles its own state
				},
			});

			const pill = installSelectionPill(editor, filePath, (arg) =>
				startDraftRef.current(arg),
			);
			pillsRef.current.set(filePath, pill);

			installCommentKeyBindings(editor.getModifiedEditor(), {
				addAtCaret: () => {
					const pos = editor.getModifiedEditor().getPosition();
					if (!pos) return;
					const snippet =
						editor
							.getModifiedEditor()
							.getModel()
							?.getLineContent(pos.lineNumber) ?? "";
					startDraftRef.current({
						filePath,
						startLine: pos.lineNumber,
						endLine: pos.lineNumber,
						snippet,
					});
				},
				nextThread: () => navigateThreadRef.current(+1),
				prevThread: () => navigateThreadRef.current(-1),
				editFocused: () => {
					const id = focusedThreadIdRef.current;
					if (!id) return;
					const c = reviewStateRef.current.comments.find((x) => x.id === id);
					if (!c) return;
					scrollToLineRange(editor, c);
					threadActionsRef.current.get(id)?.openEdit();
				},
				toggleAddressedFocused: () => {
					const id = focusedThreadIdRef.current;
					if (!id) return;
					const c = reviewStateRef.current.comments.find((x) => x.id === id);
					if (!c) return;
					if (c.status === "open")
						void reviewStateRef.current.markAddressed(c.id);
					else void reviewStateRef.current.reopen(c.id);
				},
			});

			const markComputed = () =>
				setDiffComputed({ path: filePath, seq: ++diffSeqRef.current });
			if (editor.getLineChanges?.() != null) markComputed();
			const diffSub = editor.onDidUpdateDiff?.(markComputed);

			editor.onDidDispose(() => {
				diffSub?.dispose();
				setDiffComputed((cur) => (cur?.path === filePath ? null : cur));
				disposeAdd();
				pill.dispose();
				pillsRef.current.delete(filePath);
				registry.unregister(filePath);
			});
		},
		[ensureFileFocused, registry, onFileContent],
	);

	const handleDiffEditorUnmount = useCallback(
		(filePath: string) => {
			pillsRef.current.get(filePath)?.dispose();
			pillsRef.current.delete(filePath);
			registry.unregister(filePath);
		},
		[registry],
	);

	// Suppress selection pill while a draft for that file is active
	useEffect(() => {
		if (!currentFilePath) return;
		const pill = pillsRef.current.get(currentFilePath);
		if (!pill) return;
		pill.setSuppressed(
			addingDraft !== null && addingDraft.filePath === currentFilePath,
		);
	}, [currentFilePath, addingDraft]);

	const diffData = diffState.data;
	const diffPath = diffData?.path ?? null;
	// A re-click on the shown file must reveal against the diff read after the
	// click, not the one on screen. Recorded during render, before the editor's
	// effects can report a recompute: the computed-diff seq the current data
	// arrived at, and whether its text equals the data before it (then Monaco
	// recomputes nothing and the line changes on screen are already current).
	const diffDataMarkRef = useRef<{
		data: GitDiff | null;
		seq: number;
		sameText: boolean;
	}>({ data: null, seq: 0, sameText: false });
	if (diffDataMarkRef.current.data !== diffData) {
		const prev = diffDataMarkRef.current.data;
		diffDataMarkRef.current = {
			data: diffData,
			seq: diffSeqRef.current,
			sameText:
				prev !== null &&
				diffData !== null &&
				prev.path === diffData.path &&
				prev.originalContent === diffData.originalContent &&
				prev.modifiedContent === diffData.modifiedContent,
		};
	}
	const diffMark = diffDataMarkRef.current;
	const revealReady =
		pendingDiffReveal !== null &&
		diffComputed !== null &&
		diffComputed.path === diffPath &&
		(diffState.requestedAt ?? -Infinity) >= pendingDiffReveal.capturedAt &&
		(diffMark.sameText || diffComputed.seq > diffMark.seq);
	useEffect(() => {
		if (!pendingDiffReveal || activeSession?.reviewMode !== "changes") return;
		if (!diffPath || diffPath !== pendingDiffReveal.relativePath) return;
		if (!revealReady) return;
		const editor = registry.get(diffPath);
		if (!editor) return;
		const deleted = changes.some(
			(c) => c.path === diffPath && c.status === "D",
		);
		const target = deleted
			? editor.getOriginalEditor()
			: editor.getModifiedEditor();
		const line = pickHunkLine(
			editor.getLineChanges() ?? [],
			pendingDiffReveal.line,
		);
		if (line !== null) target.revealLineInCenter(line);
		dispatch({
			type: "session/consumePendingDiffReveal",
			worktreeId: activeWorktree.id,
		});
	}, [
		pendingDiffReveal,
		activeSession?.reviewMode,
		diffPath,
		revealReady,
		registry,
		changes,
		dispatch,
		activeWorktree.id,
	]);

	const draftBelongsHere =
		addingDraft !== null && addingDraft.filePath === currentFilePath;

	// Working-tree changes are diffed against HEAD, not the merge target.
	const baseName = "HEAD";
	const unchangedFilePath = activeSession?.unchangedFilePath ?? null;
	const changesEmptyState = (() => {
		if (changes.length === 0) {
			return (
				<ViewerState
					title="Working tree is clean"
					lines={[`No changes to review on ${baseName}.`]}
					actions={[
						{
							label: "Browse commits",
							onClick: () =>
								void guardSubjectChange(() =>
									dispatch({
										type: "session/setReviewMode",
										worktreeId: activeWorktree.id,
										reviewMode: "commits",
									}),
								),
						},
					]}
				/>
			);
		}
		if (unchangedFilePath) {
			return (
				<ViewerState
					title="No changes in this file"
					lines={[`${unchangedFilePath} matches ${baseName}.`]}
					actions={[
						{
							label: "Show the file",
							onClick: () =>
								void guardSubjectChange(() =>
									dispatch({
										type: "session/selectFile",
										worktreeId: activeWorktree.id,
										relativePath: unchangedFilePath,
									}),
								),
						},
					]}
				/>
			);
		}
		return null;
	})();

	return (
		<section className="shell-panel shell-viewer-panel">
			<InlineMountsBridge
				registry={registry}
				filePath={currentFilePath}
				comments={inlineComments}
				draft={
					draftBelongsHere && addingDraft
						? {
								startLine: addingDraft.startLine,
								endLine: addingDraft.endLine,
							}
						: null
				}
				draftBody={draftBelongsHere ? (addingDraft?.body ?? "") : ""}
				draftJustOpened={draftJustOpenedRef}
				onDraftChange={updateAddingDraftBody}
				threadActions={threadActionsRef}
				onSave={async (id, body) => {
					try {
						const res = await reviewState.update(id, body);
						if (res && "ok" in res && !res.ok) {
							toast.show(
								`Failed to update comment: ${(res as { ok: false; error: string }).error}`,
							);
							return false;
						}
						return true;
					} catch (e) {
						toast.show(`Failed to update: ${(e as Error).message}`);
						return false;
					}
				}}
				onToggleAddressed={async (id) => {
					const c = reviewState.comments.find((x) => x.id === id);
					if (!c) return;
					try {
						if (c.status === "open") await reviewState.markAddressed(id);
						else await reviewState.reopen(id);
					} catch (e) {
						toast.show(`Failed: ${(e as Error).message}`);
					}
				}}
				onDelete={async (id) => {
					const snapshot = reviewState.comments.find((c) => c.id === id);
					const mayMoveFocus = watchThreadFocus();
					try {
						await reviewState.remove(id);
					} catch (e) {
						toast.show(`Failed to delete: ${(e as Error).message}`);
						return;
					}
					if (!snapshot) return;
					if (pendingUndoRef.current)
						toast.dismiss(pendingUndoRef.current.toastId);
					const toastId = toast.show("Comment deleted", {
						ttlMs: 6000,
						action: {
							label: "Undo",
							onSelect: () => {
								pendingUndoRef.current = null;
								void reviewState.restore(snapshot);
							},
						},
					});
					pendingUndoRef.current = { toastId, snapshot };
					if (mayMoveFocus()) focusHostEditor(currentFilePath);
				}}
				onEditEnd={() => focusHostEditor(currentFilePath)}
				onSubmitDraft={async () => {
					if (!addingDraft || addingDraft.body.trim().length === 0) return;
					const mayMoveFocus = watchThreadFocus();
					try {
						await reviewState.create({
							filePath: addingDraft.filePath,
							startLine: addingDraft.startLine,
							endLine: addingDraft.endLine,
							snippet: addingDraft.snippet,
							body: addingDraft.body.trim(),
							source: addingDraft.source,
							commitSha: addingDraft.commitSha,
						});
						setAddingDraft(null);
						if (mayMoveFocus()) focusHostEditor(currentFilePath);
					} catch (e) {
						toast.show(`Failed to save: ${(e as Error).message}`);
					}
				}}
				onCancelDraft={() => {
					setAddingDraft(null);
					focusHostEditor(currentFilePath);
				}}
			/>
			{activeSession?.reviewMode === "commits" &&
			commitDetailState.message !== null &&
			commitDetailState.data === null ? (
				<p className="shell-error">{commitDetailState.message}</p>
			) : activeSession?.reviewMode === "commits" && commitDetailState.data ? (
				<CommitDiffStack
					key={commitDetailState.data.sha}
					workspaceId={activeWorkspaceId ?? ""}
					worktreeId={activeWorktree.id}
					detail={commitDetailState.data}
					focusedPath={activeSession.selectedCommitFilePath}
					resolvedTheme={resolvedTheme}
					sideBySide={sideBySide}
					onEditorMount={(filePath, editor) => {
						handleDiffEditorMount(filePath, editor);
					}}
					onEditorUnmount={handleDiffEditorUnmount}
				/>
			) : activeSession?.reviewMode === "files" &&
			  activeSession.selectedFilePath ? (
				<FileViewer
					ref={inlineEditorRef}
					workspaceId={activeWorkspaceId ?? ""}
					worktreeId={activeWorktree.id}
					relativePath={activeSession.selectedFilePath}
					resolvedTheme={resolvedTheme}
					onSaved={bumpRefreshKey}
					reloadKey={refreshKey}
					pendingReveal={activeSession.pendingReveal}
					onConsumePendingReveal={() =>
						dispatch({
							type: "session/consumePendingReveal",
							worktreeId: activeWorktree.id,
						})
					}
					onSearchFiles={onSearchFiles}
					onClose={onClose}
				/>
			) : activeSession?.reviewMode === "changes" && diffState.data ? (
				<DiffViewer
					key={diffState.data.path}
					path={diffState.data.path}
					content={diffState.data.content}
					originalContent={diffState.data.originalContent}
					modifiedContent={diffState.data.modifiedContent}
					resolvedTheme={resolvedTheme}
					sideBySide={sideBySide}
					onMount={(filePath, editor) => {
						handleDiffEditorMount(filePath, editor);
					}}
				/>
			) : activeSession?.reviewMode === "changes" &&
			  activeSession.selectedChangedFilePath &&
			  diffState.message !== null &&
			  diffState.data === null ? (
				<p className="shell-error">{diffState.message}</p>
			) : activeSession?.reviewMode === "changes" &&
			  activeSession.selectedChangedFilePath &&
			  diffState.data === null ? (
				<p className="shell-empty-state">Loading diff…</p>
			) : activeSession?.reviewMode === "changes" && changesEmptyState ? (
				changesEmptyState
			) : activeSession?.reviewMode === "commits" &&
			  !activeSession.selectedCommitSha ? (
				<p className="shell-empty-state">Select a commit to inspect it.</p>
			) : (
				<p className="shell-empty-state">
					Select a file or changed file to inspect it.
				</p>
			)}
		</section>
	);
}
