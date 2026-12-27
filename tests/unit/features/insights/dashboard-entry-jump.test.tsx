// @vitest-environment jsdom
import { act, fireEvent, screen } from "@testing-library/react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	autoRunsApi,
	fromTerminal,
	startAutoRunsMain,
} from "../../helpers/auto-runs-main";
import { backend } from "../../helpers/fake-desktop";
import { makeRun } from "../../plugins/helpers/make-auto-run-json";

const roots: Root[] = [];
vi.mock("react-dom/client", async (importOriginal) => {
	const client = await importOriginal<typeof import("react-dom/client")>();
	return {
		...client,
		createRoot: (container: HTMLElement) => {
			const root = client.createRoot(container);
			roots.push(root);
			return root;
		},
	};
});
vi.mock("xterm", () => import("../auto-runs/fake-xterm"));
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

type Main = ReturnType<typeof startAutoRunsMain>;

beforeEach(() => {
	backend.reset();
	vi.resetModules();
});

// The entry never unmounts what it renders.
afterEach(() => act(() => roots.splice(0).forEach((root) => root.unmount())));

/** The detached window, with the run open that `terminal` supervises. */
async function openRun(terminal: string) {
	backend.running.set(terminal, {
		id: terminal,
		workspaceId: "ws-1",
		worktreeId: "/repos/A",
	});
	const run = makeRun({ supervisor: fromTerminal(terminal), startedBy: null });
	const main = startAutoRunsMain([run], { detached: true });
	(window as unknown as { phingoo: unknown }).phingoo = {
		autoRuns: autoRunsApi,
		insights: {
			coverageAnchors: async () => ({ ok: false }),
			onShowView: (cb: (view: unknown) => void) =>
				cb({ view: "runs", runId: run.id }),
		},
		usage: { queryRange: async () => ({ ok: false }) },
		workspace: { readRestoreState: async () => ({ workspaces: [] }) },
	};
	document.body.innerHTML = '<div id="root"></div>';
	await act(async () => {
		await import("../../../../src/dashboard");
	});
	const button = await screen.findByRole("button", { name: /^go to / });
	return { main, press: () => act(async () => void fireEvent.click(button)) };
}

const refusals: [string, string, (main: Main, terminal: string) => void][] = [
	[
		"the supervisor has exited",
		"There is no session to go to any more.",
		(_, terminal) => backend.running.delete(terminal),
	],
	[
		"the main window is closed",
		"The main window is closed.",
		(main) => void (main.window = null),
	],
	[
		"the main window is being reloaded",
		"The main window is still loading.",
		(main) => void (main.window!.isLoadingMainFrame = () => true),
	],
	[
		"the main process fails while it looks",
		"no terminals",
		() =>
			vi.spyOn(backend.running, "values").mockImplementation(() => {
				throw new Error("no terminals");
			}),
	],
];

it.each(refusals)(
	"a press in the detached window says why nothing happens: %s",
	async (_, reason, happens) => {
		const { main, press } = await openRun("t-1");
		happens(main, "t-1");

		await press();

		expect(
			screen.getByText(`Could not go to the session. ${reason}`),
		).toBeTruthy();
		expect(main.done).toEqual([]);
	},
);

it("a press in the detached window leaves the rest to the main window", async () => {
	const { main, press } = await openRun("t-1");

	await press();

	expect(main.done).toEqual(["raise main", "jump in main"]);
	expect(screen.queryByText(/^Could not go/)).toBeNull();
});
