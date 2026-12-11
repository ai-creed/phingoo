import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { SettingsProvider } from "../../../src/app/hooks/use-settings";
import {
	DEFAULT_PERSISTED_SETTINGS,
	type PersistedSettingsV1,
} from "../../../shared/models/persisted-settings";
import { PhoneBridgeDialogGate } from "../../../src/app/components/PhoneBridgeDialogGate";

vi.mock("../../../src/components/settings/PhoneBridgeDialog", () => ({
	PhoneBridgeDialog: (p: { open: boolean }) => (
		<div data-testid="phone-bridge-dialog" data-open={String(p.open)} />
	),
}));

function settingsWith(enabled: boolean): PersistedSettingsV1 {
	return { ...DEFAULT_PERSISTED_SETTINGS, phoneBridge: { enabled } } as never;
}

function seedPhoneBridge(enabled: boolean) {
	let handler: ((s: PersistedSettingsV1) => void) | undefined;
	(window as unknown as { phingoo?: unknown }).phingoo = {
		settings: { initial: settingsWith(enabled) },
		events: {
			onSettingsChanged: (h: (s: PersistedSettingsV1) => void) => {
				handler = h;
				return () => {};
			},
		},
	};
	return { broadcast: (s: PersistedSettingsV1) => act(() => handler?.(s)) };
}
afterEach(() => {
	(window as unknown as { phingoo?: unknown }).phingoo = undefined;
});

describe("PhoneBridgeDialogGate (settings-gated)", () => {
	it("renders no dialog when settings.phoneBridge.enabled is false", () => {
		seedPhoneBridge(false);
		render(
			<SettingsProvider>
				<PhoneBridgeDialogGate open onOpenChange={vi.fn()} />
			</SettingsProvider>,
		);
		expect(screen.queryByTestId("phone-bridge-dialog")).toBeNull();
	});

	it("renders PhoneBridgeDialog and forwards `open` when settings.phoneBridge.enabled is true", () => {
		seedPhoneBridge(true);
		render(
			<SettingsProvider>
				<PhoneBridgeDialogGate open onOpenChange={vi.fn()} />
			</SettingsProvider>,
		);
		expect(
			screen.getByTestId("phone-bridge-dialog").getAttribute("data-open"),
		).toBe("true");
	});

	it("calls onOpenChange(false) when a settings:changed broadcast turns the setting off while open, and stays closed when it turns on again (AC 10)", () => {
		const { broadcast } = seedPhoneBridge(true);
		const onOpenChangeSpy = vi.fn();
		function Host() {
			const [open, setOpen] = useState(true);
			return (
				<PhoneBridgeDialogGate
					open={open}
					onOpenChange={(next) => {
						onOpenChangeSpy(next);
						setOpen(next);
					}}
				/>
			);
		}
		render(
			<SettingsProvider>
				<Host />
			</SettingsProvider>,
		);
		expect(screen.getByTestId("phone-bridge-dialog")).toHaveAttribute(
			"data-open",
			"true",
		);
		expect(onOpenChangeSpy).not.toHaveBeenCalled();

		broadcast(settingsWith(false));
		expect(onOpenChangeSpy).toHaveBeenCalledWith(false);
		expect(screen.queryByTestId("phone-bridge-dialog")).toBeNull();

		broadcast(settingsWith(true));
		expect(screen.getByTestId("phone-bridge-dialog")).toHaveAttribute(
			"data-open",
			"false",
		);
		expect(screen.queryByRole("dialog")).toBeNull();
	});
});
