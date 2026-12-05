import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { Provider } from "../../../src/features/review/hooks/use-agent-install-status";
import {
	bannerVisible,
	hasInstallGap,
	installGapKind,
	installGapSignature,
	isInstallGap,
	reconcileDismissed,
	useInstallGapDismissal,
} from "../../../src/features/review/logic/use-install-gap-dismissal";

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

const none: Provider[] = [
	provider({
		id: "claude-code",
		displayName: "Claude Code",
		cliAvailable: false,
	}),
];
const allInstalled: Provider[] = [
	provider({ id: "codex", installed: true }),
	provider({ id: "claude-code", displayName: "Claude Code", installed: true }),
];
const oneGap: Provider[] = [
	provider({ id: "codex", cliAvailable: true, installed: false }),
	provider({
		id: "claude-code",
		displayName: "Claude Code",
		cliAvailable: false,
	}),
];
const twoGaps: Provider[] = [
	provider({ id: "codex", cliAvailable: true, installed: false }),
	provider({
		id: "claude-code",
		displayName: "Claude Code",
		cliAvailable: true,
		installed: false,
	}),
];

describe("install-gap pure helpers", () => {
	it("hasInstallGap: only cliAvailable && !installed counts", () => {
		expect(hasInstallGap(none)).toBe(false);
		expect(hasInstallGap(allInstalled)).toBe(false);
		expect(hasInstallGap(oneGap)).toBe(true);
		expect(hasInstallGap(twoGaps)).toBe(true);
	});

	it("installGapSignature: sorted comma-join; empty when complete", () => {
		expect(installGapSignature(none)).toBe("");
		expect(installGapSignature(allInstalled)).toBe("");
		expect(installGapSignature(oneGap)).toBe("codex");
		expect(installGapSignature(twoGaps)).toBe("claude-code,codex");
	});

	it("bannerVisible: non-empty and differs from dismissed", () => {
		expect(bannerVisible("", "")).toBe(false);
		expect(bannerVisible("codex", "codex")).toBe(false);
		expect(bannerVisible("codex", "")).toBe(true);
		expect(bannerVisible("claude-code,codex", "codex")).toBe(true);
	});

	it("reconcileDismissed: clears the stored dismissal only when complete", () => {
		expect(reconcileDismissed("", "codex")).toBe("");
		expect(reconcileDismissed("codex", "codex")).toBe("codex");
		expect(reconcileDismissed("claude-code,codex", "codex")).toBe("codex");
	});
});

describe("installGapKind", () => {
	it("classifies every provider state", () => {
		expect(installGapKind(provider({ installed: false }))).toBe("missing");
		expect(installGapKind(provider({ installed: true }))).toBeNull();
		expect(
			installGapKind(provider({ installed: false, legacyInstalled: true })),
		).toBe("legacy");
		expect(
			installGapKind(provider({ installed: true, legacyInstalled: true })),
		).toBe("legacy");
		expect(
			installGapKind(provider({ installed: false, installIncomplete: true })),
		).toBe("failed");
		expect(
			installGapKind(provider({ installed: true, installIncomplete: true })),
		).toBe("failed");
	});

	it("failed outranks legacy", () => {
		expect(
			installGapKind(
				provider({ legacyInstalled: true, installIncomplete: true }),
			),
		).toBe("failed");
	});

	it("is null without a CLI, even when incomplete or legacy", () => {
		expect(
			installGapKind(
				provider({ cliAvailable: false, installIncomplete: true }),
			),
		).toBeNull();
		expect(
			installGapKind(provider({ cliAvailable: false, legacyInstalled: true })),
		).toBeNull();
		expect(isInstallGap(provider({ cliAvailable: false }))).toBe(false);
		expect(isInstallGap(provider({ installed: false }))).toBe(true);
	});

	it("signature tokens carry the kind, sorted and comma-joined", () => {
		const mixed = [
			provider({ id: "codex", installIncomplete: true }),
			provider({
				id: "claude-code",
				installed: true,
				legacyInstalled: true,
			}),
			provider({ id: "ezio", installed: true }),
		];
		expect(installGapSignature(mixed)).toBe("claude-code:legacy,codex:failed");
		expect(hasInstallGap(mixed)).toBe(true);
	});

	it("dismissal is kind-sensitive", () => {
		const legacy = installGapSignature([
			provider({ id: "claude-code", installed: true, legacyInstalled: true }),
		]);
		const failed = installGapSignature([
			provider({ id: "claude-code", installIncomplete: true }),
		]);
		expect(bannerVisible(legacy, "claude-code")).toBe(true);
		expect(bannerVisible(legacy, "claude-code:legacy")).toBe(false);
		expect(bannerVisible(failed, "claude-code:legacy")).toBe(true);
		expect(reconcileDismissed("", "claude-code:legacy")).toBe("");
	});
});

describe("useInstallGapDismissal", () => {
	beforeEach(() => localStorage.clear());

	it("hides after dismiss, and stores the signature", () => {
		const { result, rerender } = renderHook(
			({ sig }) => useInstallGapDismissal(sig),
			{ initialProps: { sig: "codex" } },
		);
		expect(result.current.visible).toBe(true);
		act(() => result.current.dismiss());
		rerender({ sig: "codex" });
		expect(result.current.visible).toBe(false);
		expect(localStorage.getItem("ai14all.dismissedInstallGap")).toBe("codex");
	});

	it("re-shows when the gap changes to a new signature", () => {
		const { result, rerender } = renderHook(
			({ sig }) => useInstallGapDismissal(sig),
			{ initialProps: { sig: "codex" } },
		);
		act(() => result.current.dismiss());
		rerender({ sig: "codex" });
		expect(result.current.visible).toBe(false);
		rerender({ sig: "claude-code,codex" });
		expect(result.current.visible).toBe(true);
	});

	it("clear-on-complete: dismiss → complete → same gap reopens → visible again", () => {
		const { result, rerender } = renderHook(
			({ sig }) => useInstallGapDismissal(sig),
			{ initialProps: { sig: "codex" } },
		);
		act(() => result.current.dismiss());
		rerender({ sig: "codex" });
		expect(result.current.visible).toBe(false);
		// Install completes → signature empties → stored dismissal is cleared.
		rerender({ sig: "" });
		expect(localStorage.getItem("ai14all.dismissedInstallGap")).toBe("");
		// The same gap returns; it is no longer equal to the (cleared) dismissal.
		rerender({ sig: "codex" });
		expect(result.current.visible).toBe(true);
	});

	it("degrades to in-memory state when localStorage.setItem throws", () => {
		const spy = vi
			.spyOn(Storage.prototype, "setItem")
			.mockImplementation(() => {
				throw new Error("private mode");
			});
		const { result, rerender } = renderHook(
			({ sig }) => useInstallGapDismissal(sig),
			{ initialProps: { sig: "codex" } },
		);
		act(() => result.current.dismiss());
		rerender({ sig: "codex" });
		expect(result.current.visible).toBe(false); // in-memory dismissal held
		spy.mockRestore();
	});
});
