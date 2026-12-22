// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { MainColumnChrome } from "../../../src/app/components/MainColumnChrome";
import type { InsightsMemoryStatusSnapshot } from "../../../shared/contracts/commands";

type ChromeProps = ComponentProps<typeof MainColumnChrome>;

const gate = vi.hoisted(() => vi.fn());
vi.mock("../../../src/features/viewer/inline-editor-registry", async () => ({
	...(await vi.importActual<
		typeof import("../../../src/features/viewer/inline-editor-registry")
	>("../../../src/features/viewer/inline-editor-registry")),
	runInlineEditorDirtyGate: gate,
	hasInlineEditorsRegistered: () => true,
}));
vi.mock("../../../src/features/workspace/components/SessionChipBar", () => ({
	SessionChipBar: ({
		plugins,
		onDirtyClick,
	}: {
		plugins: ReactNode;
		onDirtyClick: () => void;
	}) => (
		<div>
			{plugins}
			<button onClick={onDirtyClick}>N changed</button>
		</div>
	),
}));
vi.mock("../../../src/app/components/PhoneBridgeEntryButton", () => ({
	PhoneBridgeEntryButton: () => null,
}));

function stubMemory(snapshot: InsightsMemoryStatusSnapshot) {
	const getStatus = vi.fn().mockResolvedValue(snapshot);
	(window as unknown as { phingoo: unknown }).phingoo = {
		insights: {
			memory: {
				getStatus,
				onStatus: vi.fn().mockReturnValue(() => {}),
			},
		},
	};
	return getStatus;
}

function snapshot(
	unacked: { warning: number; critical: number; notice: number },
	captureOn = true,
): InsightsMemoryStatusSnapshot {
	return {
		captureOn,
		status: { unacked },
	} as unknown as InsightsMemoryStatusSnapshot;
}

function renderChrome(extra: { onOpenInsightsMemory?: () => void } = {}) {
	const onOpenInsights = vi.fn();
	const openReview = vi.fn();
	const dispatch = vi.fn();
	const props = {
		downloadingBannerInfo: null,
		downloadedBannerInfo: null,
		onRestartUpdate: vi.fn(),
		onLaterUpdate: vi.fn(),
		chipBarRef: { current: null },
		activeWorktree: { id: "w1", label: "w", branchName: "b", path: "/p" },
		activeSession: { title: "t", note: "" },
		activeSummary: null,
		changedFileCount: 0,
		activeWorkspaceId: "ws1",
		setSidebarCollapsed: vi.fn(),
		setPendingRename: vi.fn(),
		openReview,
		openCommandPalette: vi.fn(),
		dispatch,
		noteSheetOpen: false,
		setNoteSheetOpen: vi.fn(),
		filesOverlayOpen: false,
		setFilesOverlayOpen: vi.fn(),
		trackedFilesLoader: vi.fn(),
		gitStatusMap: new Map(),
		shortcutsHelpOpen: false,
		setShortcutsHelpOpen: vi.fn(),
		appPlatform: "darwin",
		openWorktreePaths: [],
		onOpenPlugins: vi.fn(),
		onOpenPhoneBridge: vi.fn(),
		onOpenInsights,
		...extra,
	};
	render(<MainColumnChrome {...(props as unknown as ChromeProps)} />);
	return { onOpenInsights, openReview, dispatch };
}

afterEach(() => {
	gate.mockReset();
	(window as unknown as { phingoo?: unknown }).phingoo = undefined;
});

describe("MainColumnChrome insights chip memory badge", () => {
	it("shows no dot when only notices are unacknowledged", async () => {
		const getStatus = stubMemory(
			snapshot({ warning: 0, critical: 0, notice: 4 }),
		);
		renderChrome();
		await waitFor(() => expect(getStatus).toHaveBeenCalled());
		await act(async () => {});
		const chip = screen.getByTestId("insights-entry-button");
		expect(chip).toHaveAttribute("title", "Insights dashboard");
		expect(chip.querySelector(".insights-entry-button__dot")).toBeNull();
	});

	it("shows a warning dot with an aria-label", async () => {
		stubMemory(snapshot({ warning: 2, critical: 0, notice: 0 }));
		renderChrome();
		const chip = await screen.findByLabelText("Insights — memory: 2 warnings");
		const dot = chip.querySelector(".insights-entry-button__dot");
		expect(dot).toHaveAttribute("data-level", "warning");
		expect(chip).toHaveAttribute("title", "Insights — memory: 2 warnings");
	});

	it("opens the memory tab when the dot is showing", async () => {
		stubMemory(snapshot({ warning: 0, critical: 1, notice: 0 }));
		const onOpenInsightsMemory = vi.fn();
		const { onOpenInsights } = renderChrome({ onOpenInsightsMemory });
		fireEvent.click(
			await screen.findByLabelText("Insights — memory: 1 critical finding"),
		);
		expect(onOpenInsightsMemory).toHaveBeenCalledTimes(1);
		expect(onOpenInsights).not.toHaveBeenCalled();
	});

	it("falls back to onOpenInsights when the dot shows without onOpenInsightsMemory", async () => {
		stubMemory(snapshot({ warning: 1, critical: 0, notice: 0 }));
		const { onOpenInsights } = renderChrome();
		fireEvent.click(
			await screen.findByLabelText("Insights — memory: 1 warning"),
		);
		expect(onOpenInsights).toHaveBeenCalledTimes(1);
	});
});

describe("MainColumnChrome dirty chip", () => {
	it("dirty chip is gated", async () => {
		gate.mockResolvedValue("cancel");
		const cancelled = renderChrome();
		fireEvent.click(screen.getByRole("button", { name: "N changed" }));
		await act(async () => {});
		expect(gate).toHaveBeenCalledTimes(1);
		expect(cancelled.dispatch).not.toHaveBeenCalled();
		expect(cancelled.openReview).not.toHaveBeenCalled();
	});

	it("dirty chip switches to Changes and opens the viewer on proceed", async () => {
		gate.mockResolvedValue("proceed");
		const { dispatch, openReview } = renderChrome();
		fireEvent.click(screen.getByRole("button", { name: "N changed" }));
		await waitFor(() => expect(openReview).toHaveBeenCalledTimes(1));
		expect(dispatch).toHaveBeenCalledWith({
			type: "session/setReviewMode",
			worktreeId: "w1",
			reviewMode: "changes",
		});
	});
});
