import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Provider } from "../../../src/features/review/hooks/use-agent-install-status";
import { IncompleteInstallBanner } from "../../../src/features/review/components/IncompleteInstallBanner";

function provider(overrides: Partial<Provider>): Provider {
	return {
		id: "codex",
		displayName: "Codex",
		cliAvailable: true,
		configRootDetected: true,
		installed: false,
		cliPath: null,
		cliSource: "path",
		legacyInstalled: false,
		installIncomplete: false,
		lastInstallError: null,
		...overrides,
	};
}

const noGap: Provider[] = [provider({ cliAvailable: false })];
const allInstalled: Provider[] = [provider({ installed: true })];
const oneGap: Provider[] = [provider({ id: "codex", displayName: "Codex" })];
const twoGaps: Provider[] = [
	provider({ id: "codex", displayName: "Codex" }),
	provider({ id: "claude-code", displayName: "Claude Code" }),
];

describe("IncompleteInstallBanner", () => {
	beforeEach(() => localStorage.clear());

	it("renders nothing when no CLI is detected", () => {
		const { container } = render(
			<IncompleteInstallBanner providers={noGap} onInstall={() => {}} />,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("renders nothing when all detected providers are installed", () => {
		const { container } = render(
			<IncompleteInstallBanner providers={allInstalled} onInstall={() => {}} />,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("shows singular copy naming the gap provider", () => {
		render(<IncompleteInstallBanner providers={oneGap} onInstall={() => {}} />);
		expect(screen.getByText(/Connect Codex to Phingoo/i)).toBeInTheDocument();
	});

	it("shows plural copy with the count", () => {
		render(
			<IncompleteInstallBanner providers={twoGaps} onInstall={() => {}} />,
		);
		expect(
			screen.getByText(/2 agents aren't connected to Phingoo/i),
		).toBeInTheDocument();
	});

	it("fires onInstall from the Install button", () => {
		const onInstall = vi.fn();
		render(
			<IncompleteInstallBanner providers={oneGap} onInstall={onInstall} />,
		);
		fireEvent.click(screen.getByRole("button", { name: /install/i }));
		expect(onInstall).toHaveBeenCalledTimes(1);
	});

	it("dismiss hides the banner for the same gap", () => {
		const { rerender } = render(
			<IncompleteInstallBanner providers={oneGap} onInstall={() => {}} />,
		);
		fireEvent.click(screen.getByRole("button", { name: /dismiss/i }));
		rerender(
			<IncompleteInstallBanner providers={oneGap} onInstall={() => {}} />,
		);
		expect(
			screen.queryByTestId("incomplete-install-banner"),
		).not.toBeInTheDocument();
	});

	describe("legacy and failed gaps", () => {
		const legacy = (id: Provider["id"], displayName: string) =>
			provider({ id, displayName, installed: false, legacyInstalled: true });
		const failed = (id: Provider["id"], displayName: string) =>
			provider({
				id,
				displayName,
				installed: false,
				installIncomplete: true,
			});
		const show = (providers: Provider[]) =>
			render(
				<IncompleteInstallBanner providers={providers} onInstall={() => {}} />,
			);

		it("legacy one", () => {
			show([legacy("codex", "Codex")]);
			expect(
				screen.getByText(
					"⚡ ai-14all is now Phingoo — reconnect Codex to update its review and status tools",
				),
			).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "Update…" }),
			).toBeInTheDocument();
		});

		it("legacy several", () => {
			show([legacy("codex", "Codex"), legacy("claude-code", "Claude Code")]);
			expect(
				screen.getByText(
					"⚡ ai-14all is now Phingoo — reconnect 2 agents to update",
				),
			).toBeInTheDocument();
		});

		it("both-present provider uses legacy wording", () => {
			show([
				provider({
					displayName: "Codex",
					installed: true,
					legacyInstalled: true,
				}),
			]);
			expect(
				screen.getByText(/ai-14all is now Phingoo — reconnect Codex/),
			).toBeInTheDocument();
		});

		it("failed one", () => {
			show([failed("codex", "Codex")]);
			expect(
				screen.getByText(
					"⚡ Connecting Codex to Phingoo didn't finish — retry",
				),
			).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "Retry…" }),
			).toBeInTheDocument();
		});

		it("failed several", () => {
			show([failed("codex", "Codex"), failed("claude-code", "Claude Code")]);
			expect(
				screen.getByText("⚡ 2 agents didn't finish connecting — retry"),
			).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "Retry…" }),
			).toBeInTheDocument();
		});

		it("mixed legacy and failed use the generic wording", () => {
			show([legacy("codex", "Codex"), failed("claude-code", "Claude Code")]);
			expect(
				screen.getByText("⚡ 2 agents aren't connected to Phingoo"),
			).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "Install…" }),
			).toBeInTheDocument();
		});

		it("mixed kinds use the generic wording and Install", () => {
			show([
				legacy("codex", "Codex"),
				provider({ id: "claude-code", displayName: "Claude Code" }),
			]);
			expect(
				screen.getByText("⚡ 2 agents aren't connected to Phingoo"),
			).toBeInTheDocument();
			expect(
				screen.getByRole("button", { name: "Install…" }),
			).toBeInTheDocument();
		});
	});
});
