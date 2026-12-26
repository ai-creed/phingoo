import { vi } from "vitest";
import type { useWorkspaceLifecycle } from "../../../src/app/hooks/use-workspace-lifecycle";
import { createAppWorkspacesState } from "../../../src/features/workspace/logic/app-workspaces-state";

type LifecycleOptions = Parameters<typeof useWorkspaceLifecycle>[0];

/** Options that lead nowhere; a test replaces those it is about. */
export function lifecycleOptions(
	over: Partial<LifecycleOptions> = {},
): LifecycleOptions {
	return {
		appWorkspacesRef: { current: createAppWorkspacesState() },
		dispatchAppWorkspaces: vi.fn(),
		createScopedWorkspaceDispatch: () => vi.fn(),
		savedSnapshot: null,
		savedDormantWorkspaces: [],
		setSavedSnapshot: vi.fn(),
		setRestorePreference: vi.fn(),
		pendingRestoreSessionsRef: { current: {} },
		setPendingRestoreSessions: vi.fn(),
		persistRestorePreference: vi.fn(),
		setStartupMode: vi.fn(),
		setStartupError: vi.fn(),
		setError: vi.fn(),
		setRestoreWarning: vi.fn(),
		setWorkspacePickerOpen: vi.fn(),
		createSession: vi.fn(),
		sendInput: vi.fn(),
		adoptSession: vi.fn(),
		resetDefaultShellEnsured: vi.fn(),
		agentResume: "auto",
		...over,
	};
}
