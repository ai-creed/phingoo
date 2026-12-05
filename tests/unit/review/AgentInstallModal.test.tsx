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
		fireEvent.click(legacyBox);
		expect(screen.getByRole("button", { name: "Update" })).toBeInTheDocument();
		fireEvent.click(legacyBox);
		fireEvent.click(failedBox);
		expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
		fireEvent.click(legacyBox);
		expect(screen.getByRole("button", { name: "Install" })).toBeInTheDocument();
	});
});
