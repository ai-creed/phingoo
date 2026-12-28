import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
	SessionSidebar,
	type SessionSidebarWorkspace,
} from "../../../src/features/workspace/components/SessionSidebar";
import { applyAutoRuns } from "../../../src/features/auto-runs/logic/sidebar-runs";
import type { AutoRun } from "../../../shared/models/auto-run";
import { makeRow } from "../plugins/helpers/make-auto-run-json";

vi.mock("../../../src/lib/desktop-client", () => ({
	terminals: { sendInput: vi.fn() },
}));

const ago = (minutes: number) =>
	new Date(Date.now() - minutes * 60_000).toISOString();

function marked(...runs: Partial<AutoRun>[]): SessionSidebarWorkspace[] {
	const workspace: SessionSidebarWorkspace = {
		workspaceId: "ws-1",
		name: "ai-cortex",
		worktrees: runs.map((_, index) => ({
			id: `wt-${index + 1}`,
			repositoryId: "r1",
			branchName: `feat/${index + 1}`,
			path: `/repo/${index + 1}`,
			label: `feat/${index + 1}`,
			isMain: false,
		})),
		selectedWorktreeId: null,
		attentionByWorktreeId: {},
		workflowRowByWorktreeId: {
			"wt-1": {
				worktreeId: "wt-1",
				typeLabel: "SDD",
				artifact: "spec.md",
				status: "running",
				escalated: false,
				phaseName: "plan",
				roundLabel: null,
				daemonAlive: true,
			} as NonNullable<
				SessionSidebarWorkspace["workflowRowByWorktreeId"]
			>[string],
		},
		collapsedSummary: { sessionCount: 0, attentionTier: null },
		active: true,
		hydrated: true,
	};
	return applyAutoRuns(
		[workspace],
		runs.map((run, index) =>
			makeRow({
				run: { id: `run-${index + 1}`, ...run },
				workspace: {
					workspaceId: "ws-1",
					name: "ai-cortex",
					worktreeId: `wt-${index + 1}`,
				},
			}),
		),
	);
}

function renderSidebar(
	workspaces: SessionSidebarWorkspace[],
	props: Partial<Parameters<typeof SessionSidebar>[0]> = {},
) {
	const handlers = { onSelect: vi.fn(), onOpenAutoRun: vi.fn() };
	const view = render(
		<SessionSidebar
			workspaces={workspaces}
			collapsed={false}
			onToggleCollapsed={vi.fn()}
			onLoadWorkspace={vi.fn()}
			onOpenWorkspace={vi.fn()}
			onCreateWorktree={vi.fn()}
			onRemoveWorktree={vi.fn()}
			onRemoveWorkspace={vi.fn()}
			{...handlers}
			{...props}
		/>,
	);
	return { ...view, ...handlers };
}

const card = (container: HTMLElement) =>
	container.querySelector<HTMLButtonElement>("button.run-card")!;
const lines = (container: HTMLElement) =>
	[...card(container).children].map((line) => line.textContent);
const rowButton = (container: HTMLElement) =>
	container.querySelector<HTMLButtonElement>("button.shell-sidebar__item")!;

describe("SessionSidebar auto-runs", () => {
	it("a marked row has the icon and the run card, not the workflow card", () => {
		const { container } = renderSidebar(marked({ lastEntryAt: ago(2) }));

		const mark = screen.getByLabelText("auto-run");
		expect(mark.getAttribute("data-nf")).toBe("\u{F167A}");
		expect(lines(container)).toEqual([
			"plan execution · task 61/66",
			"working· 2m ago",
		]);
		expect(container.querySelector(".workflow-row")).toBeNull();
		const row = rowButton(container);
		expect(row.title).toBe("Auto-run: its agents run in the background.");
		expect(row.getAttribute("aria-label")).toBe("auto-run feat/1");
		expect(row.contains(mark)).toBe(true);
		expect(container.querySelector("button button")).toBeNull();
	});

	it("leaves an unmarked row without icon, card or title", () => {
		const workspaces = marked({});
		delete workspaces[0].autoRunByWorktreeId;
		const { container } = renderSidebar(workspaces);
		expect(screen.queryByLabelText("auto-run")).toBeNull();
		expect(card(container)).toBeNull();
		expect(rowButton(container).hasAttribute("title")).toBe(false);
		expect(rowButton(container).getAttribute("aria-label")).toBe("feat/1");
	});

	it("a quiet card with no provable start has no age", () => {
		const { container } = renderSidebar(
			marked({
				quiet: true,
				lastEntryAt: ago(1),
				turn: {
					agent: "claude",
					role: "implementer",
					round: 1,
					since: ago(30),
				},
			}),
		);
		expect(lines(container)[1]).toBe("quiet");
	});

	it("the card's click does not reach the row", async () => {
		const user = userEvent.setup();
		const { container, onSelect, onOpenAutoRun } = renderSidebar(marked({}));

		await user.click(card(container));
		expect(onOpenAutoRun.mock.calls).toEqual([["run-1"]]);
		expect(onSelect).not.toHaveBeenCalled();

		rowButton(container).focus();
		await user.tab();
		expect(document.activeElement).toBe(card(container));
		await user.keyboard("{Enter}");
		await user.keyboard(" ");
		expect(onOpenAutoRun).toHaveBeenCalledTimes(3);
		expect(onSelect).not.toHaveBeenCalled();
	});

	it("a row's click still selects its session", async () => {
		const { container, onSelect } = renderSidebar(marked({}));
		await userEvent.click(rowButton(container));
		expect(onSelect.mock.calls).toEqual([["ws-1", "wt-1"]]);
	});

	it.each([
		["halted and done", ["halted", "done"], "actionRequired"],
		["done only", ["done"], "ready"],
		["working only", ["running"], null],
	])(
		"a folded header shows the highest tier among its runs: %s",
		(_name, states, tier) => {
			const workspaces = marked(...states.map((state) => ({ state })));
			const { container } = renderSidebar(workspaces, {
				collapsedWorkspaceIds: ["ws-1"],
			});
			const header = container.querySelector<HTMLElement>(
				".shell-sidebar__workspace-header",
			)!;
			const dot = header.querySelector(".shell-sidebar__workspace-rollup-dot");
			expect(dot?.getAttribute("data-tier") ?? null).toBe(tier);
			if (tier) {
				expect(within(header).getByRole("img").getAttribute("aria-label")).toBe(
					tier === "ready"
						? "An auto-run here is ready"
						: "An auto-run here needs you",
				);
			}
		},
	);

	it("shows no header dot while the workspace is unfolded", () => {
		const { container } = renderSidebar(marked({ state: "halted" }));
		expect(
			container.querySelector(".shell-sidebar__workspace-rollup-dot"),
		).toBeNull();
	});

	it("a finished run keeps its ready dot on the collapsed rail", () => {
		const { container } = renderSidebar(marked({ state: "done" }), {
			collapsed: true,
		});
		expect(
			within(rowButton(container)).getByTestId("row-ready-dot"),
		).toBeTruthy();
		expect(rowButton(container).textContent).toBe("F");
	});

	it.each([
		["a halted run", { state: "halted" }, 1],
		["a finished run", { state: "done" }, 0],
		["a working run", {}, 0],
	])(
		"on the collapsed rail only a run that needs you has the action dot: %s",
		(_name, run, count) => {
			renderSidebar(marked(run), { collapsed: true });
			expect(screen.queryAllByTestId("row-action-dot")).toHaveLength(count);
		},
	);

	it("another row that needs you has no action dot", () => {
		const workspaces = marked({ state: "halted" });
		delete workspaces[0].autoRunByWorktreeId;
		const { container } = renderSidebar(workspaces, { collapsed: true });
		expect(rowButton(container).getAttribute("data-attention")).toBe(
			"actionRequired",
		);
		expect(screen.queryByTestId("row-action-dot")).toBeNull();
	});

	it("only a marked row is styled as an auto-run's", () => {
		const workspaces = marked({}, {});
		delete workspaces[0].autoRunByWorktreeId!["wt-2"];
		const { container } = renderSidebar(workspaces);
		const rows = container.querySelectorAll(".shell-sidebar__row");
		expect([...rows].map((row) => row.hasAttribute("data-auto-run"))).toEqual([
			true,
			false,
		]);
	});

	it("the collapsed rail has the signal and neither icon nor card", () => {
		const { container } = renderSidebar(marked({ state: "halted" }), {
			collapsed: true,
		});
		expect(rowButton(container).getAttribute("data-attention")).toBe(
			"actionRequired",
		);
		expect(
			screen.getByTestId("workspace-rollup-dot").getAttribute("data-tier"),
		).toBe("actionRequired");
		expect(screen.queryByLabelText("auto-run")).toBeNull();
		expect(card(container)).toBeNull();
	});
});
