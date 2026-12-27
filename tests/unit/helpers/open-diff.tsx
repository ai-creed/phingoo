import { useEffect, useRef, useState } from "react";
import { vi } from "vitest";
import type { ReviewComment } from "../../../shared/models/review-comment";
import { ReviewCommentService } from "../../../services/review/review-comment-service";
import type { ReviewCommentStore } from "../../../services/review/review-comment-store";
import type { UseActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { DiffViewerPane } from "../../../src/features/review/components/DiffViewerPane";
import { useReviewComments } from "../../../src/features/review/hooks/use-review-comments";
import { createDiffEditorRegistry } from "../../../src/features/review/logic/diff-editor-registry";
import { ToastProvider } from "../../../src/features/ui/toast/ToastProvider";
import { desktopClient } from "./fake-desktop";

const FILE = "a.ts";

vi.mock("../../../src/features/viewer/components/DiffViewer", () => ({
	DiffViewer: function FakeDiffViewer({
		path,
		onMount,
	}: {
		path: string;
		onMount: (path: string, editor: unknown) => void;
	}) {
		const ref = useRef<HTMLDivElement>(null);
		useEffect(() => {
			const dom = ref.current!;
			const disposed: (() => void)[] = [];
			const modified = {
				changeViewZones: (change: (zones: unknown) => void) =>
					change({ addZone: () => "zone", removeZone: () => {} }),
				getDomNode: () => dom,
				getContainerDomNode: () => dom,
				getLayoutInfo: () => ({ contentLeft: 0, contentWidth: 600 }),
				onDidLayoutChange: () => ({ dispose: () => {} }),
				focus: () => dom.focus(),
			};
			onMount(path, {
				getModifiedEditor: () => modified,
				onDidDispose: (run: () => void) => void disposed.push(run),
			});
			return () => disposed.forEach((run) => run());
			// eslint-disable-next-line react-hooks/exhaustive-deps -- mounts once
		}, []);
		return <div ref={ref} tabIndex={-1} data-testid="diff-editor" />;
	},
}));
vi.mock("../../../src/features/review/logic/comment-key-bindings", () => ({
	installCommentKeyBindings: () => {},
}));
vi.mock("../../../src/features/review/logic/diff-editor-decorations", () => ({
	installAddAffordances: () => () => {},
	scrollToLineRange: () => {},
}));
vi.mock("../../../src/features/review/logic/inline-comment-widgets", () => ({
	installSelectionPill: () => ({ dispose: () => {}, setSuppressed: () => {} }),
}));

/** The real service of the main process, without its file. */
export function startReviewComments(): ReviewCommentService {
	const service = new ReviewCommentService({
		load: async () => [],
		save: async () => {},
	} as unknown as ReviewCommentStore);
	Object.assign(desktopClient.reviewComments, {
		list: async (worktreeId: string) => ({
			comments: structuredClone(service.listByWorktree(worktreeId)),
		}),
		update: (id: string, body: string) => service.update(id, { body }),
		markAddressed: (id: string) => service.markAddressed(id),
		reopen: async (id: string) => ({ comment: await service.reopen(id) }),
		delete: async (id: string) => ({ deleted: await service.delete(id) }),
		restore: (comment: ReviewComment) => service.restore(comment),
		onChanged: (tell: () => void) => service.onChange(tell),
	});
	return service;
}

export const commentIn = (
	service: ReviewCommentService,
	worktreeId: string,
	body: string,
	line = 1,
) =>
	service.create({
		worktreeId,
		filePath: FILE,
		startLine: line,
		endLine: line,
		snippet: "x",
		body,
		source: "working-tree",
		commitSha: null,
	});

const none = () => {};

/**
 * For `useAlso`: the changed file of the session on the screen with its
 * comments, while its file view is open.
 */
export function useDiffView({
	activeWorkspaceId,
	workspaceState,
	worktrees,
	dispatch,
}: UseActiveWorkspace) {
	const { selectedWorktreeId, sessionsByWorktreeId } = workspaceState;
	const reviewState = useReviewComments(selectedWorktreeId);
	const [registry] = useState(createDiffEditorRegistry);
	const worktree = worktrees.find(({ id }) => id === selectedWorktreeId);
	const session = worktree && sessionsByWorktreeId[worktree.id];
	if (!session?.viewerOpen) return null;
	return (
		<ToastProvider>
			<DiffViewerPane
				activeWorktree={worktree!}
				activeSession={{
					...session,
					reviewMode: "changes",
					selectedChangedFilePath: FILE,
				}}
				activeWorkspaceId={activeWorkspaceId}
				diffState={{
					data: {
						path: FILE,
						content: "",
						originalContent: "a",
						modifiedContent: "b",
					},
					stale: false,
					message: null,
				}}
				commitDetailState={{ data: null, stale: false, message: null }}
				changes={[{ path: FILE, status: "M" }]}
				sideBySide={false}
				onSearchFiles={none}
				onClose={none}
				reviewState={reviewState}
				registry={registry}
				resolvedTheme="light"
				hideAddressed={false}
				currentFilePath={FILE}
				addingDraft={null}
				setAddingDraft={none}
				updateAddingDraftBody={none}
				bumpRefreshKey={none}
				dispatch={dispatch}
				inlineEditorRef={{ current: null }}
				focusedThreadId={null}
				onFocusedThreadChange={none}
			/>
		</ToastProvider>
	);
}
