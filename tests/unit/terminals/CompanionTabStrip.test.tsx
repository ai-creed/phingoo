import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CompanionTabStrip } from "../../../src/features/terminals/components/CompanionTabStrip";
import type { ProcessSession } from "../../../shared/models/process-session";

function proc(overrides: Partial<ProcessSession>): ProcessSession {
	return {
		id: "p",
		workspaceId: "ws1",
		worktreeId: "wt1",
		terminalSessionId: "t-p",
		origin: "adHoc",
		presetId: null,
		label: "p",
		command: null,
		status: "running",
		lastActivityAt: null,
		lastOutputPreview: null,
		exitCode: null,
		pinned: false,
		attentionState: "idle",
		agentAttentionReasons: {},
		agentAttentionClearedAt: null,
		agentDetected: false,
		provider: null,
		...overrides,
	} as ProcessSession;
}

const claude = proc({
	id: "c",
	label: "claude",
	provider: "claude",
	attentionState: "actionRequired",
});
const zsh = proc({
	id: "z",
	label: "zsh",
	status: "exited",
	exitCode: 0,
	attentionState: "idle",
});

function renderStrip(activeProcessId = "c") {
	const handlers = {
		onSelect: vi.fn(),
		onRefit: vi.fn(),
		onRestart: vi.fn(),
		onClose: vi.fn(),
	};
	render(
		<CompanionTabStrip
			tabs={[
				{ process: claude, slotIndex: 0 },
				{ process: zsh, slotIndex: 2 },
			]}
			activeProcessId={activeProcessId}
			{...handlers}
		/>,
	);
	return handlers;
}

describe("CompanionTabStrip", () => {
	it("tabs", () => {
		renderStrip();
		const tabs = screen.getAllByRole("tab");
		expect(tabs).toHaveLength(2);
		expect(tabs[0]).toHaveTextContent("claude");
		expect(tabs[0]).toHaveAttribute("data-status", "running");
		expect(tabs[0]).toHaveAttribute("data-attention", "actionRequired");
		expect(tabs[0]).toHaveAttribute("aria-selected", "true");
		expect(tabs[1]).toHaveTextContent("zsh");
		expect(tabs[1]).toHaveAttribute("data-status", "exited");
		expect(tabs[1]).toHaveAttribute("data-attention", "idle");
		expect(tabs[1]).toHaveAttribute("aria-selected", "false");
	});

	it("tab click selects process", () => {
		const { onSelect } = renderStrip();
		fireEvent.click(screen.getAllByRole("tab")[1]);
		expect(onSelect).toHaveBeenCalledWith("z");
	});

	it("actions", () => {
		const { onRefit, onRestart, onClose } = renderStrip("z");
		fireEvent.click(screen.getByLabelText("Refit terminal"));
		fireEvent.click(screen.getByLabelText("Restart shell"));
		fireEvent.click(screen.getByLabelText("Close shell"));
		expect(onRefit).toHaveBeenCalledWith("z");
		expect(onRestart).toHaveBeenCalledWith(zsh);
		expect(onClose).toHaveBeenCalledWith(zsh);
		expect(screen.queryByLabelText("Promote to master")).toBeNull();
	});
});
