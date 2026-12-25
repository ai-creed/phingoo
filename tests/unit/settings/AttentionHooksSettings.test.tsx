import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	AttentionHookCliStatus,
	AttentionHookRequest,
	AttentionHookResult,
} from "../../../shared/contracts/attention-hooks";
import { AttentionHooksSettings } from "../../../src/features/settings/components/AttentionHooksSettings";

const row = (
	over: Partial<AttentionHookCliStatus> = {},
): AttentionHookCliStatus => ({
	target: "claude",
	label: "Claude Code",
	state: "not-installed",
	installed: false,
	updateAvailable: false,
	problem: null,
	...over,
});

function mount(rows: AttentionHookCliStatus[]) {
	const result = (
		request: AttentionHookRequest,
		dryRun: boolean,
	): AttentionHookResult => ({
		...request,
		dryRun,
		outcome: "changed",
		report: dryRun
			? "Claude Code: would change\n  edit ~/.claude/settings.json\n    + hooks"
			: "Claude Code: changed\n  backup: /b",
		status: dryRun
			? (rows.find((r) => r.target === request.target) ?? null)
			: row({
					target: request.target,
					state: request.action === "install" ? "installed" : "not-installed",
					installed: request.action === "install",
				}),
	});
	const hooks = {
		status: vi.fn().mockResolvedValue(rows),
		preview: vi.fn(async (r: AttentionHookRequest) => result(r, true)),
		apply: vi.fn(async (r: AttentionHookRequest) => result(r, false)),
	};
	(window as never as Record<string, unknown>).phingoo = {
		attention: { hooks },
	};
	render(<AttentionHooksSettings />);
	return hooks;
}

describe("AttentionHooksSettings", () => {
	beforeEach(() => {
		(window as never as Record<string, unknown>).phingoo = {};
	});

	it("renders nothing where the bridge has no hook installer", () => {
		const { container } = render(<AttentionHooksSettings />);
		expect(container).toBeEmptyDOMElement();
	});

	it("shows one row per detected CLI with its status, and installs nothing on its own", async () => {
		const hooks = mount([
			row(),
			row({
				target: "codex",
				label: "Codex",
				state: "installed",
				installed: true,
			}),
			row({
				target: "gemini",
				label: "Gemini CLI",
				state: "cannot-parse",
				problem: "comments are not supported",
			}),
		]);
		const claude = await screen.findByTestId("settings-attention-hooks-claude");
		expect(claude).toHaveTextContent("Claude Code");
		expect(claude).toHaveTextContent("not installed");
		expect(
			screen.getByTestId("settings-attention-hooks-codex"),
		).toHaveTextContent("installed");
		expect(
			screen.getByTestId("settings-attention-hooks-gemini"),
		).toHaveTextContent("cannot parse");
		expect(screen.getByRole("alert")).toHaveTextContent(
			"Gemini CLI: comments are not supported. The file was left untouched.",
		);

		// What each state allows.
		const button = (name: string) => screen.getByRole("button", { name });
		expect(button("Install hooks for Claude Code")).toBeEnabled();
		expect(button("Remove hooks for Claude Code")).toBeDisabled();
		expect(button("Install hooks for Codex")).toBeDisabled();
		expect(button("Remove hooks for Codex")).toBeEnabled();
		expect(button("Install hooks for Gemini CLI")).toBeDisabled();
		expect(button("Preview changes for Gemini CLI")).toBeEnabled();

		expect(hooks.status).toHaveBeenCalledTimes(1);
		expect(hooks.preview).not.toHaveBeenCalled();
		expect(hooks.apply).not.toHaveBeenCalled();
	});

	it("says so when no supported CLI is set up", async () => {
		mount([]);
		expect(
			await screen.findByText(
				"No supported agent CLI is set up on this machine.",
			),
		).toBeInTheDocument();
	});

	it("previews the dry-run diff without applying anything", async () => {
		const hooks = mount([row()]);
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Preview changes for Claude Code",
			}),
		);
		expect(hooks.preview).toHaveBeenCalledWith({
			target: "claude",
			action: "install",
		});
		const result = await screen.findByTestId("settings-attention-hooks-result");
		expect(result).toHaveTextContent(
			"Installing hooks for Claude Code would change:",
		);
		expect(result).toHaveTextContent("+ hooks");
		expect(hooks.apply).not.toHaveBeenCalled();
	});

	it("previews the removal for a CLI whose hooks are installed", async () => {
		const hooks = mount([row({ state: "installed", installed: true })]);
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Preview changes for Claude Code",
			}),
		);
		expect(hooks.preview).toHaveBeenCalledWith({
			target: "claude",
			action: "uninstall",
		});
	});

	it("installs on click, by CLI id only, and updates the row", async () => {
		const hooks = mount([row()]);
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Install hooks for Claude Code",
			}),
		);
		expect(hooks.apply).toHaveBeenCalledWith({
			target: "claude",
			action: "install",
		});
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: "Remove hooks for Claude Code" }),
			).toBeEnabled(),
		);
		expect(screen.getByRole("status")).toHaveTextContent(
			"Claude Code: hooks installed.",
		);

		await userEvent.click(
			screen.getByRole("button", { name: "Remove hooks for Claude Code" }),
		);
		expect(hooks.apply).toHaveBeenLastCalledWith({
			target: "claude",
			action: "uninstall",
		});
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent(
				"Claude Code: hooks removed.",
			),
		);
	});

	it("offers an update when a newer hook set is available", async () => {
		const hooks = mount([
			row({ state: "installed", installed: true, updateAvailable: true }),
		]);
		const update = await screen.findByRole("button", {
			name: "Update hooks for Claude Code",
		});
		expect(update).toBeEnabled();
		await userEvent.click(update);
		expect(hooks.apply).toHaveBeenCalledWith({
			target: "claude",
			action: "install",
		});
	});

	it("reports a failed call instead of pretending", async () => {
		const hooks = mount([row()]);
		hooks.apply.mockRejectedValueOnce(new Error("ipc"));
		await userEvent.click(
			await screen.findByRole("button", {
				name: "Install hooks for Claude Code",
			}),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent(
			"Could not reach the hook installer. Try again.",
		);
	});
});
