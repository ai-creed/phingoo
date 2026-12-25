import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { SettingsDialog } from "../../../src/features/settings/components/SettingsDialog";
import { SettingsProvider } from "../../../src/app/hooks/use-settings";
import { DEFAULT_PERSISTED_SETTINGS } from "../../../shared/models/persisted-settings";

beforeEach(() => {
	(window as never as Record<string, unknown>).phingoo = {
		settings: {
			initial: DEFAULT_PERSISTED_SETTINGS,
			read: vi.fn().mockResolvedValue({
				settings: DEFAULT_PERSISTED_SETTINGS,
				firstRun: false,
			}),
			write: vi.fn().mockImplementation(async (patch) => ({
				...DEFAULT_PERSISTED_SETTINGS,
				...patch,
			})),
		},
		events: { onSettingsChanged: vi.fn().mockReturnValue(() => {}) },
		phoneBridge: {
			status: vi.fn().mockResolvedValue(null),
			onStatusChanged: vi.fn().mockReturnValue(() => {}),
		},
	};
});

describe("SettingsDialog", () => {
	it("shows the Phone Bridge (preview) section after Usage", () => {
		render(
			<SettingsProvider>
				<SettingsDialog open onOpenChange={() => {}} />
			</SettingsProvider>,
		);
		const usage = screen.getByRole("heading", { name: "Usage" });
		const bridge = screen.getByRole("heading", {
			name: "Phone Bridge (preview)",
		});
		expect(
			usage.compareDocumentPosition(bridge) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();
		expect(
			screen.getByRole("checkbox", { name: "enable phone bridge" }),
		).toBeInTheDocument();
	});

	it("renders the four groups and writes through on change", async () => {
		render(
			<SettingsProvider>
				<SettingsDialog open onOpenChange={() => {}} />
			</SettingsProvider>,
		);
		expect(screen.getByText("Appearance")).toBeInTheDocument();
		expect(screen.getByText("Startup")).toBeInTheDocument();
		expect(screen.getByText("Agents")).toBeInTheDocument();
		expect(screen.getByText("Usage")).toBeInTheDocument();

		await userEvent.selectOptions(
			screen.getByLabelText("Conversation resume"),
			"manual",
		);
		const api = (
			window as never as {
				phingoo: { settings: { write: ReturnType<typeof vi.fn> } };
			}
		).phingoo;
		expect(api.settings.write).toHaveBeenCalledWith({ agentResume: "manual" });
	});

	it("renders the Usage include-untracked checkbox and writes the full merged usageTelemetry", async () => {
		render(
			<SettingsProvider>
				<SettingsDialog open onOpenChange={() => {}} />
			</SettingsProvider>,
		);
		const checkbox = screen.getByLabelText("include untracked");
		expect(checkbox).toBeInTheDocument();

		await userEvent.click(checkbox);

		const api = (
			window as never as {
				phingoo: { settings: { write: ReturnType<typeof vi.fn> } };
			}
		).phingoo;
		// Writes the full merged usageTelemetry object (not a bare sub-patch), so
		// SettingsService.writeState()'s deep-merge sees every field.
		expect(api.settings.write).toHaveBeenCalledWith({
			usageTelemetry: {
				enabled: DEFAULT_PERSISTED_SETTINGS.usageTelemetry.enabled,
				includeUntracked: true,
				chipRange: DEFAULT_PERSISTED_SETTINGS.usageTelemetry.chipRange,
				codexLimitAlerts:
					DEFAULT_PERSISTED_SETTINGS.usageTelemetry.codexLimitAlerts,
				insights: DEFAULT_PERSISTED_SETTINGS.usageTelemetry.insights,
			},
		});
	});

	it("renders the Usage chip-range select and writes the full merged usageTelemetry", async () => {
		render(
			<SettingsProvider>
				<SettingsDialog open onOpenChange={() => {}} />
			</SettingsProvider>,
		);
		const select = screen.getByLabelText("Chip range");
		expect(select).toBeInTheDocument();

		await userEvent.selectOptions(select, "month");

		const api = (
			window as never as {
				phingoo: { settings: { write: ReturnType<typeof vi.fn> } };
			}
		).phingoo;
		expect(api.settings.write).toHaveBeenCalledWith({
			usageTelemetry: {
				enabled: DEFAULT_PERSISTED_SETTINGS.usageTelemetry.enabled,
				includeUntracked:
					DEFAULT_PERSISTED_SETTINGS.usageTelemetry.includeUntracked,
				chipRange: "month",
				codexLimitAlerts:
					DEFAULT_PERSISTED_SETTINGS.usageTelemetry.codexLimitAlerts,
				insights: DEFAULT_PERSISTED_SETTINGS.usageTelemetry.insights,
			},
		});
	});

	it("renders both terminal-confirm toggles and writes bare per-action patches", async () => {
		render(
			<SettingsProvider>
				<SettingsDialog open onOpenChange={() => {}} />
			</SettingsProvider>,
		);
		const restart = screen.getByLabelText("confirm before restarting a shell");
		const close = screen.getByLabelText("confirm before closing a shell");
		expect(restart).toBeChecked();
		expect(close).toBeChecked();

		await userEvent.click(restart);
		const api = (
			window as never as {
				phingoo: { settings: { write: ReturnType<typeof vi.fn> } };
			}
		).phingoo;
		expect(api.settings.write).toHaveBeenCalledWith({
			terminalConfirm: { restart: false },
		});

		await userEvent.click(close);
		expect(api.settings.write).toHaveBeenCalledWith({
			terminalConfirm: { close: false },
		});
	});
	it("has an Attention group that writes the detector and notification settings", async () => {
		render(
			<SettingsProvider>
				<SettingsDialog open onOpenChange={() => {}} />
			</SettingsProvider>,
		);
		const write = (
			window as never as {
				phingoo: { settings: { write: ReturnType<typeof vi.fn> } };
			}
		).phingoo.settings.write;
		// The shared mock merges shallowly; a nested group needs a deep merge
		// (as SettingsService.writeState does) or its other keys vanish.
		write.mockImplementation(async (patch: { attention?: object }) => ({
			...DEFAULT_PERSISTED_SETTINGS,
			attention: {
				...DEFAULT_PERSISTED_SETTINGS.attention,
				...patch.attention,
			},
		}));
		expect(
			screen.getByRole("heading", { name: "Attention" }),
		).toBeInTheDocument();

		const detector = screen.getByLabelText("Agent state detector");
		expect(detector).toHaveValue("screen");
		await userEvent.selectOptions(detector, "legacy");
		expect(write).toHaveBeenCalledWith({ attention: { detector: "legacy" } });

		expect(
			screen.getByRole("checkbox", { name: "notify when an agent needs you" }),
		).toBeChecked();
		const done = screen.getByRole("checkbox", {
			name: "notify when an agent finished its turn",
		});
		expect(done).not.toBeChecked();
		await userEvent.click(done);
		expect(write).toHaveBeenCalledWith({ attention: { notifyDone: true } });

		await userEvent.click(
			screen.getByRole("checkbox", { name: "play a sound with notifications" }),
		);
		expect(write).toHaveBeenCalledWith({ attention: { sound: false } });

		await userEvent.click(
			screen.getByRole("checkbox", { name: "desktop notifications" }),
		);
		expect(write).toHaveBeenCalledWith({
			attention: { notifications: false },
		});
	});
});
