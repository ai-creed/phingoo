import { useCallback, useState } from "react";
import type { InsightsShowView } from "../../../../../shared/contracts/auto-runs";

export type InsightsInitialView = InsightsShowView | undefined;

/**
 * Open state of the insights overlay. Only a request for a particular view (the
 * memory badge, a run) opens it there; every other open path starts on the
 * default view, so one such request never makes its tab sticky.
 */
export function useInsightsOverlayState() {
	const [open, setOpen] = useState(false);
	const [initialView, setInitialView] =
		useState<InsightsInitialView>(undefined);
	// Bumped on every view request; keys the overlay so a request while it is
	// already open remounts it on that view.
	const [viewRequest, setViewRequest] = useState(0);

	const openDashboard = useCallback(() => {
		setInitialView(undefined);
		setOpen(true);
	}, []);

	const openMemoryView = useCallback(() => {
		setInitialView("memory");
		setViewRequest((n) => n + 1);
		setOpen(true);
	}, []);

	const openRun = useCallback((runId: string) => {
		setInitialView({ view: "runs", runId });
		setViewRequest((n) => n + 1);
		setOpen(true);
	}, []);

	const close = useCallback(() => setOpen(false), []);

	return {
		open,
		initialView,
		viewRequest,
		openDashboard,
		openMemoryView,
		openRun,
		close,
	};
}
