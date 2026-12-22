import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GitChange } from "../../../shared/models/git-change";
import type {
	GitCommitDetail,
	GitCommitHistory,
} from "../../../shared/models/git-commit-review";
import type { RemoteStatus } from "../../../shared/models/git-remote-status";
import type { Worktree } from "../../../shared/models/worktree";
import type { WorktreeSession } from "../../../shared/models/worktree-session";
import type {
	DiffLoadState,
	ReviewLoadState,
} from "../hooks/review-load-state";
import type {
	WorkspaceAction,
	WorkspaceState,
} from "../../features/workspace/logic/workspace-state";
import type { ResolvedTheme } from "../../lib/use-theme";
import type { InlineEditorHandle } from "../../features/viewer/components/InlineEditor";
import { ReviewProgressHeader } from "../../features/review/components/ReviewProgressHeader";
import { CommentMinimap } from "../../features/review/components/CommentMinimap";
import { ReviewRail } from "../../features/review/components/ReviewRail";
import { DiffViewerPane } from "../../features/review/components/DiffViewerPane";
import { ViewerHeader } from "../../features/review/components/ViewerHeader";
import type { SubjectPickerProps } from "../../features/review/components/SubjectPicker";
import {
	chooseDiffLayout,
	layoutAfterPresentation,
	type DiffLayout,
} from "../../features/review/logic/diff-layout";
import {
	changedStepState,
	commitStepState,
	stepChangedFile,
	stepCommit,
} from "../../features/review/logic/viewer-stepping";
import { useSettings } from "../hooks/use-settings";
import { guardSubjectChange } from "../../features/review/logic/guard-subject-change";
import { runCommentJump } from "../../features/review/logic/queue-jump";
import { filterHideAddressed } from "../../features/review/logic/group-comments";
import { usePendingCommentJump } from "../../features/review/hooks/use-pending-comment-jump";
import { useReviewedFiles } from "../../features/review/hooks/use-reviewed-files";
import { scrollToLineRange } from "../../features/review/logic/diff-editor-decorations";
import { useToast } from "../../features/ui/toast/use-toast";
import { createDiffEditorRegistry } from "../../features/review/logic/diff-editor-registry";
import {
	navigateToNextDiff,
	navigateToPrevDiff,
} from "../../features/review/logic/diff-navigation";
import { useKeyboardShortcut } from "../hooks/use-keyboard-shortcut";
import { detectPlatform } from "../shortcut-registry";
import { useRegisterCommands } from "../../features/command-palette/hooks/use-command-registry";
import type { Command } from "../../features/command-palette/logic/command";
import type { useReviewComments } from "../../features/review/hooks/use-review-comments";
import type { ReviewCommentSource } from "../../../shared/models/review-comment";
import type { ReviewComment } from "../../../shared/models/review-comment";

export type NewCommentDraft = {
	filePath: string;
	startLine: number;
	endLine: number;
	snippet: string;
	body: string;
	source: ReviewCommentSource;
	commitSha: string | null;
};

type ReviewState = ReturnType<typeof useReviewComments>;

type Props = {
	activeWorktree: Worktree;
	activeSession: WorktreeSession | null;
	activeWorkspaceId: string | null;
	workspaceState: WorkspaceState;
	changes: GitChange[];
	openCommentCounts: Record<string, number>;
	commitHistoryState: ReviewLoadState<GitCommitHistory>;
	commitDetailState: ReviewLoadState<GitCommitDetail>;
	diffState: DiffLoadState;
	remoteStatus: RemoteStatus | null;
	selectedCommitOpenCommentCount: number;
	gitSummaryError: boolean;
	gitSummaryMessage: string | null;
	gitSummaryStale: boolean;
	reviewState: ReviewState;
	reviewRailWidth: number;
	handleReviewRailResizeStart: (e: React.MouseEvent<HTMLDivElement>) => void;
	resolvedTheme: ResolvedTheme;
	installCtaVisible: boolean;
	onOpenInstall: () => void;
	dispatch: (action: WorkspaceAction) => void;
	handlePushBranch: (force: boolean) => Promise<void>;
	handleSelectChangedFile: (relativePath: string) => void;
	setDiscardPath: (next: string | null) => void;
	bumpRefreshKey: () => void;
	refreshKey?: number;
	addingDraft: NewCommentDraft | null;
	setAddingDraft: (next: NewCommentDraft | null) => void;
	updateAddingDraftBody: (body: string) => void;
	pendingCommentJump: number;
	onConsumePendingCommentJump: () => void;
	onOpenViewer: () => void;
	presentation: "split" | "full" | "forced-full";
	onToggleFull: () => void;
	onSetFull: (full: boolean) => void;
	onOpenFilesOverlay: () => void;
	onRefresh: () => void;
	onCloseReview: () => void;
	/** ⌘T shows the rail for symbol search without writing `railPinned`. */
	railPeek: boolean;
	onEndRailPeek: () => void;
};

/**
 * Three-tab review surface (Files / Changes / Commits) with diff viewer pane
 * and review-comment queue panel. Owns the local UI state for tree preview,
 * comment drafts, diff-editor registry, and open-editor errors. Heavier
 * shared state (active worktree, loaders, review comments) is provided by
 * the host via props.
 */
export function ReviewArea(props: Props): React.ReactElement {
	const {
		activeWorktree,
		activeSession,
		activeWorkspaceId,
		changes,
		openCommentCounts,
		commitHistoryState,
		commitDetailState,
		diffState,
		remoteStatus,
		selectedCommitOpenCommentCount,
		gitSummaryError,
		gitSummaryMessage,
		gitSummaryStale,
		reviewState,
		reviewRailWidth,
		handleReviewRailResizeStart,
		resolvedTheme,
		installCtaVisible,
		onOpenInstall,
		dispatch,
		handlePushBranch,
		handleSelectChangedFile,
		setDiscardPath,
		bumpRefreshKey,
		refreshKey,
		addingDraft,
		setAddingDraft,
		updateAddingDraftBody,
		pendingCommentJump,
		onConsumePendingCommentJump,
		onOpenViewer,
		presentation,
		onToggleFull,
		onSetFull,
		onOpenFilesOverlay,
		onRefresh,
		onCloseReview,
		railPeek,
		onEndRailPeek,
	} = props;

	const { settings, update: updateSettings } = useSettings();
	const railPinned = settings.companionViewer.railPinned;
	const railVisible = railPinned || railPeek;
	const reviewMode = activeSession?.reviewMode ?? "files";

	// Memory only: Side by side is a choice made inside Full and never persists.
	const [diffLayout, setDiffLayout] = useState<DiffLayout>("unified");
	useEffect(() => {
		setDiffLayout((layout) => layoutAfterPresentation(layout, presentation));
	}, [presentation]);

	useEffect(() => {
		if (reviewMode !== "files" && railPeek) onEndRailPeek();
	}, [reviewMode, railPeek, onEndRailPeek]);

	// Always show addressed comments inline now that the overview (which owned the
	// hide-addressed toggle) is gone. Kept as state so the value still threads
	// through the comment filter and the diff viewer.
	const [hideAddressed] = useState(false);
	const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);
	const diffEditorRegistry = useMemo(() => createDiffEditorRegistry(), []);
	const toast = useToast();
	const inlineEditorRef = useRef<InlineEditorHandle | null>(null);

	// Single reviewed-files boundary: hashes diff content as editors mount and
	// resolves which paths are currently considered reviewed (per mode).
	const reviewed = useReviewedFiles({
		worktreeId: activeWorktree.id,
		marks: activeSession?.reviewedFiles ?? [],
		dispatch,
	});

	// Record the changes-mode file's content as its diff loads, so its marker
	// resets when the file changes (commit files are recorded on editor mount,
	// via DiffViewerPane's onFileContent).
	useEffect(() => {
		if (activeSession?.reviewMode === "changes" && diffState.data) {
			reviewed.recordHash(diffState.data.path, diffState.data.modifiedContent);
		}
	}, [activeSession?.reviewMode, diffState.data, reviewed]);

	const reviewedPaths = useMemo(
		() => reviewed.reviewedPaths(changes.map((c) => c.path)),
		[reviewed, changes],
	);

	const commitFiles = commitDetailState.data?.files ?? [];
	const commitReviewedPaths = useMemo(
		() => reviewed.reviewedPaths(commitFiles.map((f) => f.path)),
		[reviewed, commitFiles],
	);
	const commitOpenCommentCounts = useMemo(() => {
		const counts: Record<string, number> = {};
		const sha = activeSession?.selectedCommitSha ?? null;
		for (const c of reviewState.comments) {
			if (c.status === "open" && c.source === "commit" && c.commitSha === sha) {
				counts[c.filePath] = (counts[c.filePath] ?? 0) + 1;
			}
		}
		return counts;
	}, [reviewState.comments, activeSession?.selectedCommitSha]);

	const progress = useMemo(() => {
		const paths =
			activeSession?.reviewMode === "commits"
				? (commitDetailState.data?.files ?? []).map((f) => f.path)
				: changes.map((c) => c.path);
		return reviewed.progress(paths);
	}, [reviewed, activeSession?.reviewMode, commitDetailState.data, changes]);

	// Lifted out of the comment-sidebar IIFE so the chip-initiated hook below can
	// call it too. Reused for both the sidebar onJump (default 500ms editor
	// budget) and the chip jump (COLD_JUMP_TIMEOUT_MS, since the overlay may have
	// just opened and the diff is still loading).
	const jumpToComment = useCallback(
		(c: ReviewComment, opts?: { editorTimeoutMs?: number }) => {
			onOpenViewer();
			return runCommentJump(c, {
				dispatch,
				getEditor: () => diffEditorRegistry.get(c.filePath) ?? null,
				onResolved: (editor) => {
					scrollToLineRange(editor, c);
					setFocusedThreadId(c.id);
				},
				onMissing: () => toast.show("File no longer in this diff"),
				editorTimeoutMs: opts?.editorTimeoutMs,
			});
		},
		[dispatch, diffEditorRegistry, toast, onOpenViewer],
	);

	// React to the review-chip "open comments" signal: jump to the first open
	// comment with the cold-open editor budget, then consume the nonce.
	usePendingCommentJump({
		nonce: pendingCommentJump,
		comments: reviewState.comments,
		jump: jumpToComment,
		onConsume: onConsumePendingCommentJump,
	});

	const currentFilePath =
		activeSession?.reviewMode === "commits"
			? (activeSession?.selectedCommitFilePath ?? null)
			: activeSession?.reviewMode === "changes"
				? (activeSession?.selectedChangedFilePath ?? null)
				: null;

	// The registry is a mutable map React cannot observe; commits mode mounts
	// the focused file's diff editor lazily AFTER the selection that computes
	// totalLines below, so registration must invalidate the memo or the minimap
	// latches totalLines=0 and renders no dots (same pattern InlineMountsBridge
	// uses to mount threads reactively).
	const [registryVersion, setRegistryVersion] = useState(0);
	useEffect(
		() => diffEditorRegistry.subscribe(() => setRegistryVersion((v) => v + 1)),
		[diffEditorRegistry],
	);

	// Total line count of the modified document, used to position minimap dots.
	// Changes mode reads the loaded diff content directly; commits mode reads the
	// live Monaco model (the diff is not held in React state there).
	const totalLines = useMemo(() => {
		void registryVersion; // re-read the registry after (de)registrations
		if (activeSession?.reviewMode === "changes" && diffState.data) {
			return diffState.data.modifiedContent.split("\n").length;
		}
		const editor = currentFilePath
			? diffEditorRegistry.get(currentFilePath)
			: null;
		return editor?.getModifiedEditor?.().getModel?.()?.getLineCount?.() ?? 0;
	}, [
		activeSession?.reviewMode,
		diffState.data,
		currentFilePath,
		diffEditorRegistry,
		registryVersion,
	]);

	const currentFileComments = useMemo(
		() =>
			filterHideAddressed(
				reviewState.comments.filter((c) => c.filePath === currentFilePath),
				hideAddressed,
			),
		[reviewState.comments, currentFilePath, hideAddressed],
	);

	const platform = useMemo(() => detectPlatform(), []);

	// Whether the active mode carries comment chrome (Changes/Commits — never Files).
	const hasCommentChrome = activeSession?.reviewMode !== "files";

	const commitEntries = commitHistoryState.data?.entries;
	const stepFile = useCallback(
		(direction: 1 | -1, e?: KeyboardEvent) => {
			let change: (() => void) | null = null;
			if (activeSession?.reviewMode === "changes") {
				const nextPath = stepChangedFile(
					changes,
					activeSession.selectedChangedFilePath,
					direction,
				);
				if (nextPath !== null) {
					change = () =>
						dispatch({
							type: "session/selectChangedFile",
							worktreeId: activeWorktree.id,
							relativePath: nextPath,
						});
				}
			} else if (activeSession?.reviewMode === "commits") {
				// The key steps commits, not files inside one: the header's step
				// buttons and ⌘. ⌘, share this path.
				const nextSha = stepCommit(
					commitEntries ?? [],
					activeSession.selectedCommitSha,
					direction,
				);
				if (nextSha !== null) {
					change = () =>
						dispatch({
							type: "session/selectCommit",
							worktreeId: activeWorktree.id,
							sha: nextSha,
						});
				}
			}
			if (!change) return;
			e?.preventDefault();
			void guardSubjectChange(change);
		},
		[
			activeSession?.reviewMode,
			activeSession?.selectedChangedFilePath,
			activeSession?.selectedCommitSha,
			changes,
			commitEntries,
			activeWorktree.id,
			dispatch,
		],
	);

	useKeyboardShortcut(
		"review.fileNext",
		platform,
		(e) => {
			stepFile(+1, e);
		},
		[stepFile],
	);
	useKeyboardShortcut(
		"review.filePrev",
		platform,
		(e) => {
			stepFile(-1, e);
		},
		[stepFile],
	);
	useKeyboardShortcut(
		"review.diffNext",
		platform,
		(e) => {
			if (!currentFilePath) return;
			const editor = diffEditorRegistry.get(currentFilePath);
			if (!editor) return;
			if (navigateToNextDiff(editor)) e.preventDefault();
		},
		[currentFilePath, diffEditorRegistry],
	);
	useKeyboardShortcut(
		"review.diffPrev",
		platform,
		(e) => {
			if (!currentFilePath) return;
			const editor = diffEditorRegistry.get(currentFilePath);
			if (!editor) return;
			if (navigateToPrevDiff(editor)) e.preventDefault();
		},
		[currentFilePath, diffEditorRegistry],
	);

	// Event-free diff-navigation callbacks for the command palette
	const goNextDiff = useCallback(() => {
		if (!currentFilePath) return;
		const editor = diffEditorRegistry.get(currentFilePath);
		if (!editor) return;
		navigateToNextDiff(editor);
	}, [currentFilePath, diffEditorRegistry]);
	const goPrevDiff = useCallback(() => {
		if (!currentFilePath) return;
		const editor = diffEditorRegistry.get(currentFilePath);
		if (!editor) return;
		navigateToPrevDiff(editor);
	}, [currentFilePath, diffEditorRegistry]);

	// Resolve the current file's modified content so the reviewed-files hook can
	// hash it. In Changes mode the diff state holds the content directly; in
	// Commits mode we read it from the live Monaco diff editor.
	const getCurrentFileContent = useCallback((): string | null => {
		if (!currentFilePath) return null;
		if (activeSession?.reviewMode === "changes") {
			return diffState.data && diffState.data.path === currentFilePath
				? diffState.data.modifiedContent
				: null;
		}
		const editor = diffEditorRegistry.get(currentFilePath);
		const model = editor?.getModifiedEditor?.().getModel?.();
		return model ? model.getValue() : null;
	}, [
		currentFilePath,
		activeSession?.reviewMode,
		diffState.data,
		diffEditorRegistry,
	]);

	const handleMarkFileViewed = useCallback(() => {
		if (!currentFilePath) return;
		const content = getCurrentFileContent();
		if (content === null) return;
		// The hook owns the mark/unmark decision and the hashing.
		reviewed.toggleViewed(currentFilePath, content);
	}, [currentFilePath, getCurrentFileContent, reviewed]);

	useKeyboardShortcut(
		"review.markViewed",
		platform,
		(e) => {
			e.preventDefault();
			handleMarkFileViewed();
		},
		[handleMarkFileViewed],
	);

	// Render-synced ref so reviewNavCommands can reference the latest stepFile
	// without listing it (or its churning deps) in the useMemo dependency array.
	// This prevents an infinite render loop: stepFile's deps include `changes`
	// and `commitDetailState.data` which may produce new references every render;
	// putting stepFile directly in useMemo deps would cause reviewNavCommands to
	// churn → useRegisterCommands re-fires → version bump → re-render → loop.
	const stepFileRef = useRef(stepFile);
	stepFileRef.current = stepFile;

	// Same render-synced-ref pattern as stepFileRef: handleMarkFileViewed closes
	// over churning deps (diffState.data), so reference it via a ref to keep
	// reviewNavCommands stable and avoid a re-register loop.
	const handleMarkFileViewedRef = useRef(handleMarkFileViewed);
	handleMarkFileViewedRef.current = handleMarkFileViewed;

	const reviewNavCommands = useMemo<Command[]>(
		() => [
			{
				id: "review.fileNext",
				title: "Next file",
				group: "Review",
				keybindingId: "review.fileNext",
				run: () => stepFileRef.current(+1),
				isAvailable: () =>
					(activeSession?.reviewMode === "changes" && changes.length > 1) ||
					activeSession?.reviewMode === "commits",
			},
			{
				id: "review.filePrev",
				title: "Previous file",
				group: "Review",
				keybindingId: "review.filePrev",
				run: () => stepFileRef.current(-1),
				isAvailable: () =>
					(activeSession?.reviewMode === "changes" && changes.length > 1) ||
					activeSession?.reviewMode === "commits",
			},
			{
				id: "review.diffNext",
				title: "Next diff in file",
				group: "Review",
				keybindingId: "review.diffNext",
				run: goNextDiff,
				isAvailable: () => !!currentFilePath,
			},
			{
				id: "review.diffPrev",
				title: "Previous diff in file",
				group: "Review",
				keybindingId: "review.diffPrev",
				run: goPrevDiff,
				isAvailable: () => !!currentFilePath,
			},
			{
				id: "review.markViewed",
				title: "Mark file viewed",
				group: "Review",
				keybindingId: "review.markViewed",
				run: () => handleMarkFileViewedRef.current(),
				isAvailable: () =>
					!!currentFilePath && activeSession?.reviewMode !== "files",
			},
		],
		[
			goNextDiff,
			goPrevDiff,
			currentFilePath,
			activeSession?.reviewMode,
			changes.length,
		],
	);
	useRegisterCommands(reviewNavCommands, [reviewNavCommands]);

	const subject: SubjectPickerProps =
		reviewMode === "changes"
			? {
					kind: "changes",
					current:
						activeSession?.selectedChangedFilePath ??
						activeSession?.unchangedFilePath ??
						null,
					items: changes.map((change) => ({
						path: change.path,
						status: change.status,
						viewed: reviewedPaths.includes(change.path),
					})),
					onPick: (path) =>
						void guardSubjectChange(() =>
							dispatch({
								type: "session/selectChangedFile",
								worktreeId: activeWorktree.id,
								relativePath: path,
							}),
						),
				}
			: reviewMode === "commits"
				? {
						kind: "commits",
						current: activeSession?.selectedCommitSha ?? null,
						items: (commitEntries ?? []).map((entry) => ({
							sha: entry.sha,
							shortSha: entry.shortSha,
							subject: entry.subject,
						})),
						onPick: (sha) =>
							void guardSubjectChange(() =>
								dispatch({
									type: "session/selectCommit",
									worktreeId: activeWorktree.id,
									sha,
								}),
							),
					}
				: {
						kind: "files",
						current: activeSession?.selectedFilePath ?? null,
						onOpenOverlay: onOpenFilesOverlay,
					};

	const step =
		reviewMode === "changes"
			? changedStepState(
					changes,
					activeSession?.selectedChangedFilePath ?? null,
				)
			: reviewMode === "commits"
				? commitStepState(
						commitEntries ?? [],
						activeSession?.selectedCommitSha ?? null,
					)
				: null;

	const handleToggleRail = () => {
		if (railVisible) {
			if (railPinned) {
				void updateSettings({ companionViewer: { railPinned: false } });
			}
			onEndRailPeek();
		} else {
			void updateSettings({ companionViewer: { railPinned: true } });
		}
	};

	const handleDiffLayout = (next: DiffLayout) => {
		const { layout, setFull } = chooseDiffLayout(next, presentation);
		setDiffLayout(layout);
		if (setFull !== null) onSetFull(setFull);
	};

	const sideBySide = diffLayout === "side-by-side" && presentation !== "split";

	const hasMinimap = reviewMode !== "files" && currentFilePath;
	// A split viewer can be narrower than the rail's stored width, so there the
	// rail is held to a share of the viewer and the file keeps the rest.
	const railCapped = presentation === "split";
	const railColumn = railCapped
		? "minmax(0, var(--review-rail-cap))"
		: `minmax(0, ${reviewRailWidth}px)`;
	const gridTemplateColumns = [
		railVisible ? `${railColumn} 8px` : null,
		"minmax(0, 1fr)",
		hasMinimap ? "24px" : null,
	]
		.filter((column) => column !== null)
		.join(" ");

	return (
		<div className="shell-review-area">
			<ViewerHeader
				mode={reviewMode}
				changedCount={changes.length}
				viewed={progress}
				railPinned={railVisible}
				presentation={presentation}
				diffLayout={diffLayout}
				subject={subject}
				step={step}
				fileViewed={
					reviewMode === "changes" && currentFilePath
						? reviewedPaths.includes(currentFilePath)
						: null
				}
				canToggleViewed={getCurrentFileContent() !== null}
				onMode={(mode) =>
					void guardSubjectChange(() =>
						dispatch({
							type: "session/setReviewMode",
							worktreeId: activeWorktree.id,
							reviewMode: mode,
						}),
					)
				}
				onToggleRail={handleToggleRail}
				onToggleFull={onToggleFull}
				onClose={onCloseReview}
				onRefresh={onRefresh}
				onStep={(direction) => stepFile(direction)}
				onDiffLayout={handleDiffLayout}
				onToggleViewed={handleMarkFileViewed}
			/>
			<div className="shell-review-shell">
				<div
					className="shell-review-grid"
					data-testid="review-grid"
					data-focused-thread-id={focusedThreadId ?? ""}
					style={
						{
							gridTemplateColumns,
							...(railCapped
								? { "--review-rail-cap": `min(${reviewRailWidth}px, 40%)` }
								: {}),
						} as React.CSSProperties
					}
				>
					{railVisible ? (
						<>
							<ReviewRail
								activeWorktree={activeWorktree}
								activeSession={activeSession}
								activeWorkspaceId={activeWorkspaceId}
								changes={changes}
								openCommentCounts={openCommentCounts}
								reviewedPaths={reviewedPaths}
								commitReviewedPaths={commitReviewedPaths}
								commitOpenCommentCounts={commitOpenCommentCounts}
								commitHistoryState={commitHistoryState}
								commitDetailState={commitDetailState}
								remoteStatus={remoteStatus}
								selectedCommitOpenCommentCount={selectedCommitOpenCommentCount}
								gitSummaryError={gitSummaryError}
								gitSummaryStale={gitSummaryStale}
								gitSummaryMessage={gitSummaryMessage}
								dispatch={dispatch}
								handleSelectChangedFile={handleSelectChangedFile}
								setDiscardPath={setDiscardPath}
								handlePushBranch={handlePushBranch}
								installCtaVisible={installCtaVisible}
								onOpenInstall={onOpenInstall}
								onToggleViewed={() => handleMarkFileViewed()}
								header={
									hasCommentChrome ? (
										<ReviewProgressHeader
											reviewed={progress.reviewed}
											total={progress.total}
										/>
									) : null
								}
							/>

							<div
								role="separator"
								aria-orientation="vertical"
								aria-label="Resize review rail"
								data-testid="review-rail-resize-handle"
								className="shell-review-grid__resize-handle"
								onMouseDown={handleReviewRailResizeStart}
							/>
						</>
					) : null}

					<DiffViewerPane
						activeWorktree={activeWorktree}
						activeSession={activeSession}
						activeWorkspaceId={activeWorkspaceId}
						diffState={diffState}
						commitDetailState={commitDetailState}
						changes={changes}
						sideBySide={sideBySide}
						onSearchFiles={onOpenFilesOverlay}
						onClose={onCloseReview}
						reviewState={reviewState}
						registry={diffEditorRegistry}
						resolvedTheme={resolvedTheme}
						hideAddressed={hideAddressed}
						currentFilePath={currentFilePath}
						addingDraft={addingDraft}
						setAddingDraft={setAddingDraft}
						updateAddingDraftBody={updateAddingDraftBody}
						bumpRefreshKey={bumpRefreshKey}
						refreshKey={refreshKey}
						dispatch={dispatch}
						inlineEditorRef={inlineEditorRef}
						focusedThreadId={focusedThreadId}
						onFocusedThreadChange={setFocusedThreadId}
						onFileContent={reviewed.recordHash}
					/>

					{activeSession?.reviewMode !== "files" && currentFilePath ? (
						<CommentMinimap
							comments={currentFileComments}
							totalLines={totalLines}
							progress={progress}
							onJump={(c) => void jumpToComment(c)}
							onToggleAddressed={async (id) => {
								const c = reviewState.comments.find((x) => x.id === id);
								if (!c) return;
								if (c.status === "open") await reviewState.markAddressed(id);
								else await reviewState.reopen(id);
							}}
						/>
					) : null}
				</div>
			</div>
		</div>
	);
}
