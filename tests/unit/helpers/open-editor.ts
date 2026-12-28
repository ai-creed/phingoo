import { fireEvent, screen } from "@testing-library/react";
import { createElement, useEffect, useState } from "react";
import { vi } from "vitest";
import type { UseActiveWorkspace } from "../../../src/app/hooks/use-active-workspace";
import { InlineEditor } from "../../../src/features/viewer/components/InlineEditor";
import type { renderApp } from "./app-hooks";

vi.mock("@monaco-editor/react", async () => {
	const { fakeMonaco } = await import("./fake-monaco");
	return { __esModule: true, default: fakeMonaco };
});

type App = Pick<ReturnType<typeof renderApp>, "does">;

/** The file that is open in each session. */
export const readme = (folder: string) => `${folder}/README.md`;

/** For `useAlso`: the open file of the session on the screen, as App shows it. */
export function useOpenFile({
	activeWorkspaceId,
	workspaceState,
	dispatch,
}: UseActiveWorkspace) {
	const worktreeId = workspaceState.selectedWorktreeId;
	const [reloadKey, setReloadKey] = useState(0);
	useEffect(() => setReloadKey((key) => key + 1), [worktreeId]);
	if (!activeWorkspaceId || !worktreeId) return null;
	return createElement(InlineEditor, {
		workspaceId: activeWorkspaceId,
		worktreeId,
		relativePath: "README.md",
		resolvedTheme: "dark",
		reloadKey,
		pendingReveal:
			workspaceState.sessionsByWorktreeId[worktreeId].pendingReveal,
		onConsumePendingReveal: () =>
			dispatch({ type: "session/consumePendingReveal", worktreeId }),
	});
}

/** For `useAlso`: the same, but only while the file view of the session is open. */
export function useFileView(workspaces: UseActiveWorkspace) {
	const file = useOpenFile(workspaces);
	const { selectedWorktreeId, sessionsByWorktreeId } =
		workspaces.workspaceState;
	return selectedWorktreeId &&
		sessionsByWorktreeId[selectedWorktreeId]?.viewerOpen
		? file
		: null;
}

export const monaco = () => screen.getByTestId<HTMLTextAreaElement>("monaco");
export const text = () => monaco().value;
export const typeText = (app: App, value: string) =>
	app.does(() => fireEvent.change(monaco(), { target: { value } }));
export const save = (app: App) =>
	app.does(() => fireEvent.keyDown(monaco(), { key: "s", metaKey: true }));
export const press = (app: App, name: string) =>
	app.does(() => fireEvent.click(screen.getByRole("button", { name })));
/** Whether the operator is asked what happens to the unsaved text. */
export const isAsked = () =>
	screen.queryByRole("button", { name: "Cancel" }) !== null;
