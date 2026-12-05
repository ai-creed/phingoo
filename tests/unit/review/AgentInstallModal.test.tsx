import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { AgentInstallModal } from "../../../src/features/review/components/AgentInstallModal";
import type {
	AgentInstallStatus,
	Provider,
} from "../../../src/features/review/hooks/use-agent-install-status";

function makeStatus(
	installResults: Array<{
		id: "claude-code" | "codex" | "ezio";
		ok: boolean;
		message: string | null;
	}>,
	providers?: Provider[],
): AgentInstallStatus {
	return {
		providers: providers ?? [
			{
				id: "claude-code",
				displayName: "Claude Code",
				cliAvailable: true,
				configRootDetected: true,
				installed: true,
				cliPath: "/usr/local/bin/claude",
				cliSource: "path",
				legacyInstalled: false,
				installIncomplete: false,
				lastInstallError: null,
			},
		],
		mcpPort: 9999,
		bindError: null,
		refresh: vi.fn(async () => {}),
		install: vi.fn(async () => installResults),
		uninstall: vi.fn(async () => []),
		pickCliPath: vi.fn(async () => ({ canceled: true, path: null })),
		setCliOverride: vi.fn(async () => ({
			providers: [],
			mcp: { port: 9999, bindError: null },
		})),
	};
}

async function installViaModal(status: AgentInstallStatus) {
	render(<AgentInstallModal open onClose={() => {}} status={status} />);
	fireEvent.click(screen.getByRole("checkbox"));
	fireEvent.click(screen.getByRole("button", { name: "Install" }));
}

describe("AgentInstallModal result rendering", () => {
	it("shows the status message instead of Installed when ok carries one", async () => {
		await installViaModal(
			makeStatus([
				{ id: "claude-code", ok: true, message: "Already up to date" },
			]),
		);
		expect(await screen.findByText("Already up to date")).toBeInTheDocument();
		expect(screen.queryByText(/^Installed/)).not.toBeInTheDocument();
	});

	it("keeps the Installed rendering when ok has no message", async () => {
		await installViaModal(
			makeStatus([{ id: "claude-code", ok: true, message: null }]),
		);
		expect(await screen.findByText(/Installed/)).toBeInTheDocument();
	});

	it("still renders failures as Failed: <message>", async () => {
		await installViaModal(
			makeStatus([{ id: "claude-code", ok: false, message: "boom" }]),
		);
		expect(await screen.findByText("Failed: boom")).toBeInTheDocument();
	});
});

const baseProvider: Provider = {
	id: "claude-code",
	displayName: "Claude Code",
	cliAvailable: true,
	configRootDetected: true,
	installed: true,
	cliPath: "/usr/local/bin/claude",
	cliSource: "path",
	legacyInstalled: false,
	installIncomplete: false,
	lastInstallError: null,
};

function renderWith(providers: Provider[]) {
	render(
		<AgentInstallModal
			open
			onClose={() => {}}
			status={makeStatus([], providers)}
		/>,
	);
}

const LEGACY_NOTE =
	"Uses the old ai-14all name — updating replaces it. Files you added to the old skill folders are kept.";

describe("AgentInstallModal legacy and failed rows", () => {
	it("shows the legacy note for legacy-only and both-present rows, without installed", () => {
		renderWith([
			{ ...baseProvider, installed: false, legacyInstalled: true },
			{
				...baseProvider,
				id: "codex",
				displayName: "Codex",
				installed: true,
				legacyInstalled: true,
			},
		]);
		expect(screen.getAllByText(LEGACY_NOTE)).toHaveLength(2);
		expect(screen.queryByText(/· installed/)).not.toBeInTheDocument();
	});

	it("shows the last error on a failed row with shell-error", () => {
		renderWith([
			{
				...baseProvider,
				installed: false,
				installIncomplete: true,
				lastInstallError: "disk full",
			},
		]);
		const el = screen.getByText("Last attempt didn't finish: disk full");
		expect(el).toHaveClass("shell-error");
		expect(screen.queryByText(/· installed/)).not.toBeInTheDocument();
	});

	it("uses fallback copy on a failed row without an error", () => {
		renderWith([
			{
				...baseProvider,
				installed: false,
				installIncomplete: true,
				lastInstallError: null,
			},
		]);
		expect(screen.getByText("Last attempt didn't finish.")).toHaveClass(
			"shell-error",
		);
	});

	it("keeps · installed for a clean installed row", () => {
		renderWith([baseProvider]);
		expect(screen.getByText(/· installed/)).toBeInTheDocument();
		expect(screen.queryByText(LEGACY_NOTE)).not.toBeInTheDocument();
	});

	it("labels the footer button Update, Retry or Install by selected kinds", () => {
		renderWith([
			{ ...baseProvider, installed: false, legacyInstalled: true },
			{
				...baseProvider,
				id: "codex",
				displayName: "Codex",
				installed: false,
				installIncomplete: true,
				lastInstallError: "x",
			},
		]);
		const [legacyBox, failedBox] = screen.getAllByRole("checkbox");
		// Both gap rows start ticked: mixed kinds read Install.
		expect(screen.getByRole("button", { name: "Install" })).toBeInTheDocument();
		fireEvent.click(failedBox);
		expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
		fireEvent.click(legacyBox);
		fireEvent.click(failedBox);
		expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
	});

	it("preselects gap providers so the footer reads Update, but not clean installed ones", () => {
		renderWith([
			{ ...baseProvider, installed: false, legacyInstalled: true },
			{ ...baseProvider, id: "codex", displayName: "Codex" },
		]);
		const [legacyBox, cleanBox] = screen.getAllByRole("checkbox");
		expect(legacyBox).toBeChecked();
		expect(cleanBox).not.toBeChecked();
		expect(screen.getByRole("button", { name: "Update" })).toBeEnabled();
	});

	it("keeps manual ticks when providers refresh while open", () => {
		const legacy = { ...baseProvider, installed: false, legacyInstalled: true };
		const codex = {
			...baseProvider,
			id: "codex" as const,
			displayName: "Codex",
		};
		const { rerender } = render(
			<AgentInstallModal
				open
				onClose={() => {}}
				status={makeStatus([], [legacy, codex])}
			/>,
		);
		const [legacyBox, cleanBox] = screen.getAllByRole("checkbox");
		fireEvent.click(legacyBox);
		fireEvent.click(cleanBox);
		rerender(
			<AgentInstallModal
				open
				onClose={() => {}}
				status={makeStatus([], [legacy, codex])}
			/>,
		);
		expect(legacyBox).not.toBeChecked();
		expect(cleanBox).toBeChecked();
	});

	it("truncates a long last error and puts the full text in title", () => {
		const long = "e".repeat(300);
		renderWith([
			{
				...baseProvider,
				installed: false,
				installIncomplete: true,
				lastInstallError: long,
			},
		]);
		const el = screen.getByTitle(long);
		expect(el).toHaveClass("shell-error");
		expect(el.textContent).toBe(
			`Last attempt didn't finish: ${"e".repeat(160)}…`,
		);
	});

	it("hides the last-error note once an install result exists for the row", async () => {
		const failedRow: Provider = {
			...baseProvider,
			installed: false,
			installIncomplete: true,
			lastInstallError: "disk full",
		};
		render(
			<AgentInstallModal
				open
				onClose={() => {}}
				status={makeStatus(
					[{ id: "claude-code", ok: false, message: "disk full" }],
					[failedRow],
				)}
			/>,
		);
		expect(
			screen.getByText("Last attempt didn't finish: disk full"),
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText("Failed: disk full")).toBeInTheDocument();
		expect(screen.queryByText(/Last attempt didn't finish/)).toBeNull();
	});
});
