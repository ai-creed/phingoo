import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneBridgeSettingsSection } from "../../../src/features/settings/components/PhoneBridgeSettingsSection";
import { SettingsProvider } from "../../../src/app/hooks/use-settings";
import {
	DEFAULT_PERSISTED_SETTINGS,
	type PersistedSettingsV1,
} from "../../../shared/models/persisted-settings";
import type { PhoneBridgeStatus } from "../../../shared/contracts/commands";

const HELP =
	"Lets a paired phone follow your agent sessions. The phone app is invite-only for now.";
const WRITE_FAILED = "Could not save this setting. Try again.";
const COULD_NOT_STOP =
	"Phone Bridge could not be stopped. Quit Phingoo to close it.";

function settingsWith(enabled: boolean): PersistedSettingsV1 {
	return { ...DEFAULT_PERSISTED_SETTINGS, phoneBridge: { enabled } } as never;
}

function status(overrides: Partial<PhoneBridgeStatus>): PhoneBridgeStatus {
	return { residualListener: false, ...overrides } as PhoneBridgeStatus;
}

type Harness = {
	write: ReturnType<typeof vi.fn>;
	update: ReturnType<typeof vi.fn>;
	statusFn: ReturnType<typeof vi.fn>;
	unsubscribeStatus: ReturnType<typeof vi.fn>;
	broadcastSettings: (s: PersistedSettingsV1) => void;
	pushStatus: (s: PhoneBridgeStatus) => void;
};

function install(opts: {
	enabled?: boolean;
	write?: (patch: unknown) => Promise<unknown>;
	status?: () => Promise<PhoneBridgeStatus | null>;
}): Harness {
	let settingsHandler: ((s: PersistedSettingsV1) => void) | undefined;
	let statusHandler: ((s: PhoneBridgeStatus) => void) | undefined;
	const write = vi.fn(opts.write ?? (async () => settingsWith(true)));
	const update = vi.fn();
	const statusFn = vi.fn(opts.status ?? (async () => null));
	const unsubscribeStatus = vi.fn();
	(window as unknown as { phingoo: unknown }).phingoo = {
		settings: {
			initial: settingsWith(opts.enabled ?? false),
			write,
			update,
		},
		events: {
			onSettingsChanged: (h: (s: PersistedSettingsV1) => void) => {
				settingsHandler = h;
				return () => {};
			},
		},
		phoneBridge: {
			status: statusFn,
			onStatusChanged: (h: (s: PhoneBridgeStatus) => void) => {
				statusHandler = h;
				return unsubscribeStatus;
			},
		},
	};
	return {
		write,
		update,
		statusFn,
		unsubscribeStatus,
		broadcastSettings: (s) => act(() => settingsHandler?.(s)),
		pushStatus: (s) => act(() => statusHandler?.(s)),
	};
}

function renderSection() {
	return render(
		<SettingsProvider>
			<PhoneBridgeSettingsSection />
		</SettingsProvider>,
	);
}

const getCheckbox = () =>
	screen.getByRole("checkbox", { name: "enable phone bridge" });

afterEach(() => {
	(window as unknown as { phingoo?: unknown }).phingoo = undefined;
});

describe("PhoneBridgeSettingsSection", () => {
	let user: ReturnType<typeof userEvent.setup>;
	beforeEach(() => {
		user = userEvent.setup();
	});

	it("renders title, unchecked control and help text by default (AC 1)", () => {
		install({});
		renderSection();
		expect(
			screen.getByRole("heading", { name: "Phone Bridge (preview)" }),
		).toBeInTheDocument();
		expect(getCheckbox()).not.toBeChecked();
		expect(screen.getByText(HELP)).toBeInTheDocument();
	});

	it("writes directly and is disabled while the write is in flight", async () => {
		let resolveWrite: (v: unknown) => void = () => {};
		const h = install({
			write: () => new Promise((r) => (resolveWrite = r)),
		});
		renderSection();
		await user.click(getCheckbox());
		expect(h.write).toHaveBeenCalledWith({ phoneBridge: { enabled: true } });
		expect(h.update).not.toHaveBeenCalled();
		expect(getCheckbox()).toBeDisabled();
		expect(getCheckbox()).not.toBeChecked();
		await act(async () => resolveWrite(settingsWith(true)));
	});

	it("becomes checked from the settings:changed broadcast, not from the write result", async () => {
		const h = install({ write: async () => settingsWith(true) });
		renderSection();
		await user.click(getCheckbox());
		expect(getCheckbox()).toBeEnabled();
		expect(getCheckbox()).not.toBeChecked();
		h.broadcastSettings(settingsWith(true));
		expect(getCheckbox()).toBeChecked();
	});

	it("a failed write leaves it unchecked and shows the error line (AC 7)", async () => {
		install({
			write: async () => {
				throw new Error("disk full");
			},
		});
		renderSection();
		await user.click(getCheckbox());
		expect(await screen.findByRole("alert")).toHaveTextContent(WRITE_FAILED);
		expect(getCheckbox()).not.toBeChecked();
		expect(getCheckbox()).toBeEnabled();
	});

	it("clears the write failure line when the next write starts", async () => {
		let attempt = 0;
		let resolveSecond: (v: unknown) => void = () => {};
		install({
			write: () => {
				attempt += 1;
				if (attempt === 1) return Promise.reject(new Error("nope"));
				return new Promise((r) => (resolveSecond = r));
			},
		});
		renderSection();
		await user.click(getCheckbox());
		expect(await screen.findByRole("alert")).toHaveTextContent(WRITE_FAILED);
		await user.click(getCheckbox());
		expect(screen.queryByRole("alert")).toBeNull();
		await act(async () => resolveSecond(settingsWith(true)));
	});

	it("shows the could-not-stop line when status has residualListener and the setting is off (AC 16)", async () => {
		install({ status: async () => status({ residualListener: true }) });
		renderSection();
		expect(await screen.findByRole("alert")).toHaveTextContent(COULD_NOT_STOP);
	});

	it("shows the could-not-stop line after a status change pushes residualListener", async () => {
		const h = install({ status: async () => status({}) });
		renderSection();
		await act(async () => {});
		expect(screen.queryByRole("alert")).toBeNull();
		h.pushStatus(status({ residualListener: true }));
		expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_STOP);
	});

	it("hides the could-not-stop line while the setting is on", async () => {
		install({
			enabled: true,
			status: async () => status({ residualListener: true }),
		});
		renderSection();
		await act(async () => {});
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("keeps the could-not-stop line when a write also fails, and shows both", async () => {
		install({
			status: async () => status({ residualListener: true }),
			write: async () => {
				throw new Error("nope");
			},
		});
		renderSection();
		expect(await screen.findByRole("alert")).toHaveTextContent(COULD_NOT_STOP);
		await user.click(getCheckbox());
		expect(await screen.findByText(WRITE_FAILED)).toBeInTheDocument();
		const alerts = screen.getAllByRole("alert").map((el) => el.textContent);
		expect(alerts).toEqual([COULD_NOT_STOP, WRITE_FAILED]);
	});

	it("a status change that arrives before the initial status response is not overwritten by it", async () => {
		let resolveInitial: (s: PhoneBridgeStatus | null) => void = () => {};
		const h = install({
			status: () =>
				new Promise<PhoneBridgeStatus | null>((resolve) => {
					resolveInitial = resolve;
				}),
		});
		renderSection();
		h.pushStatus(status({ residualListener: true }));
		expect(await screen.findByRole("alert")).toHaveTextContent(COULD_NOT_STOP);
		await act(async () => {
			resolveInitial(status({ residualListener: false }));
		});
		expect(screen.getByRole("alert")).toHaveTextContent(COULD_NOT_STOP);
	});

	it("shows no error line while status is still null", async () => {
		install({ status: () => new Promise(() => {}) });
		renderSection();
		await act(async () => {});
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("stays usable when the status fetch rejects", async () => {
		const h = install({
			status: async () => {
				throw new Error("ipc down");
			},
		});
		renderSection();
		await act(async () => {});
		expect(screen.queryByRole("alert")).toBeNull();
		await user.click(getCheckbox());
		expect(h.write).toHaveBeenCalledWith({ phoneBridge: { enabled: true } });
	});

	it("unsubscribes from status changes on unmount", () => {
		const h = install({});
		const { unmount } = renderSection();
		unmount();
		expect(h.unsubscribeStatus).toHaveBeenCalledTimes(1);
	});
});
