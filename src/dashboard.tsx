// Second renderer entry (electron.vite.config.ts renderer input map) for the
// detached insights window (design spec §2 decision 4): a standalone root
// that renders the SAME `InsightsDashboard` surface the main window's
// overlay uses, with host="window" so the titlebar/reattach affordance
// renders instead of the overlay's detach/close actions.
// Side-effect import: must stay the first import. It copies saved interface
// preferences to their current storage keys before any other module is
// evaluated or reads them.
import "./lib/run-legacy-storage-migration";
import type { InsightsShowView } from "../shared/contracts/auto-runs";
import { useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { InsightsDashboard } from "./features/insights/InsightsDashboard";
import { useMemoryStatus } from "./features/insights/memory/hooks/use-memory-status";
import { useRendererMemoryReporter } from "./features/insights/memory/hooks/use-renderer-memory-reporter";
import { loadWorkspaceIndex } from "./features/insights/workspaceIndex";
import type { WorkspaceIndex } from "./features/insights/workspaceRows";
import { ToastProvider } from "./features/ui/toast/ToastProvider";
import { useTheme } from "./lib/use-theme";
// All app CSS flows through the single cascade authority (src/main.tsx does
// the same import) — see src/styles/index.css and
// docs/shared/styling-architecture.md.
import "./styles/index.css";

// Subscribed at module top level so a view pushed on did-finish-load (before
// React mounts) is buffered instead of dropped; DashboardRoot seeds from it.
interface ViewRequest {
	view: InsightsShowView | undefined;
	seq: number;
}
let bufferedRequest: ViewRequest = { view: undefined, seq: 0 };
const viewListeners = new Set<(request: ViewRequest) => void>();
window.phingoo?.insights?.onShowView((view) => {
	// A view this window cannot show must not remount the dashboard.
	if (view !== "memory" && view?.view !== "runs") return;
	// seq increments on every event so a repeat request for the same view
	// still remounts the dashboard (key={seq}).
	bufferedRequest = { view, seq: bufferedRequest.seq + 1 };
	for (const listener of viewListeners) listener(bufferedRequest);
});

function DashboardRoot() {
	// Same call pattern as the main shell's tree (src/main.tsx -> App): applies
	// data-theme synchronously on first render and keeps it converged with
	// settings/menu changes, so the detached window never flashes the wrong
	// palette or drifts from the main window's theme.
	useTheme();
	const [workspaces, setWorkspaces] = useState<WorkspaceIndex>([]);
	const [processSessions, setProcessSessions] = useState<
		Array<{ id: string; label: string }>
	>([]);
	const [request, setRequest] = useState<ViewRequest>(bufferedRequest);
	useEffect(() => {
		void loadWorkspaceIndex().then(setWorkspaces);
		// Plan decision 8: this window has no live state, so labels come from
		// the persisted restore snapshots.
		void window.phingoo.workspace
			.readRestoreState()
			.then((state) =>
				setProcessSessions(
					state.workspaces.flatMap((w) =>
						w.snapshot.worktreeSessions.flatMap((ws) => ws.processSessions),
					),
				),
			)
			.catch(() => {});
	}, []);
	useEffect(() => {
		viewListeners.add(setRequest);
		setRequest(bufferedRequest); // catches an event between first render and effect
		return () => {
			viewListeners.delete(setRequest);
		};
	}, []);
	const processLabels = useMemo(
		() => Object.fromEntries(processSessions.map((s) => [s.id, s.label])),
		[processSessions],
	);
	const status = useMemoryStatus();
	useRendererMemoryReporter(
		() => ({ entries: null, expected: null }),
		status?.captureOn === true,
	);
	return (
		<InsightsDashboard
			key={request.seq}
			host="window"
			initialView={request.view}
			processLabels={processLabels}
			workspaces={workspaces} // AC5: the detached host seeds the SAME registry rows as the overlay
			onReattach={() => void window.phingoo.insights.reattach()}
			onClose={() => window.close()}
			onDetach={() => {}}
			onOpenSettings={() => {}}
		/>
	);
}

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Root element not found");
createRoot(rootEl).render(
	<ToastProvider>
		<DashboardRoot />
	</ToastProvider>,
);
