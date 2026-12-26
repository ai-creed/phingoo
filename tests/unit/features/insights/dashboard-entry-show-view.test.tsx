// @vitest-environment jsdom
import { act, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import type { InsightsShowView } from "../../../../shared/contracts/auto-runs.js";

vi.mock("../../../../src/lib/run-legacy-storage-migration", () => ({}));
vi.mock("../../../../src/lib/use-theme", () => ({ useTheme: () => {} }));
vi.mock(
	"../../../../src/features/insights/memory/hooks/use-memory-status",
	() => ({ useMemoryStatus: () => null }),
);
vi.mock(
	"../../../../src/features/insights/memory/hooks/use-renderer-memory-reporter",
	() => ({ useRendererMemoryReporter: () => {} }),
);
vi.mock("../../../../src/features/insights/workspaceIndex", () => ({
	loadWorkspaceIndex: async () => [],
}));
let mounts = 0;
vi.mock("../../../../src/features/insights/InsightsDashboard", () => ({
	InsightsDashboard: ({ initialView }: { initialView?: InsightsShowView }) => {
		const [mount] = useState(() => ++mounts);
		return (
			<div data-testid="stub">
				{mount}:{JSON.stringify(initialView ?? null)}
			</div>
		);
	},
}));

it("opens the runs tab on request, again on a repeat, and ignores unknown views", async () => {
	let send: (view: unknown) => void = () => {};
	(window as unknown as { phingoo: unknown }).phingoo = {
		insights: {
			onShowView: (cb: (view: unknown) => void) => {
				send = cb;
			},
		},
		workspace: {
			readRestoreState: async () => ({ workspaces: [] }),
		},
	};
	document.body.innerHTML = '<div id="root"></div>';
	await act(async () => {
		await import("../../../../src/dashboard");
	});
	const shown = () => screen.getByTestId("stub").textContent;
	const request = { view: "runs", runId: "ar_1" };
	act(() => send(request));
	const first = mounts;
	expect(shown()).toBe(`${first}:${JSON.stringify(request)}`);
	act(() => send(request));
	expect(shown()).toBe(`${first + 1}:${JSON.stringify(request)}`);
	act(() => send("something-else"));
	expect(shown()).toBe(`${first + 1}:${JSON.stringify(request)}`);
	act(() => send("memory"));
	expect(shown()).toBe(`${first + 2}:"memory"`);
});
