import * as Dialog from "@radix-ui/react-dialog";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ReviewComment } from "../../../shared/models/review-comment";
import { isModalOpen } from "../../../src/app/logic/open-modal";
import { ConfirmDialog } from "../../../src/components/ui/confirm-dialog";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuTrigger,
} from "../../../src/components/ui/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../../../src/components/ui/dropdown-menu";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "../../../src/components/ui/tooltip";
import { InsightsOverlay } from "../../../src/features/insights/InsightsOverlay";
import { Coachmark } from "../../../src/features/onboarding/components/Coachmark";
import { TourOverlay } from "../../../src/features/onboarding/components/TourOverlay";
import { COACHMARKS } from "../../../src/features/onboarding/logic/coachmarks";
import { TOUR_STEPS } from "../../../src/features/onboarding/logic/tour-steps";
import { CommentMinimap } from "../../../src/features/review/components/CommentMinimap";
import { UsagePopover } from "../../../src/features/telemetry/UsagePopover";
import { FloatingShellPopover } from "../../../src/features/terminals/components/FloatingShellPopover";
import {
	notifyToast,
	ToastProvider,
} from "../../../src/features/ui/toast/ToastProvider";
import { ConfirmCloseDialog } from "../../../src/features/viewer/components/ConfirmCloseDialog";
import { NoteSheet } from "../../../src/features/workspace/components/NoteSheet";

vi.mock("../../../src/features/insights/InsightsDashboard", () => ({
	InsightsDashboard: () => null,
}));
vi.mock("../../../src/features/terminals/components/TerminalPane", () => ({
	TerminalPane: () => null,
}));

const none = () => {};
const anchored = (id: string, view: ReactElement) => (
	<>
		<div data-tour={id} />
		{view}
	</>
);

const comment = {
	id: "c",
	startLine: 1,
	endLine: 1,
	body: "text",
	status: "open",
} as ReviewComment;
const usage = {
	totalTokens: 0,
	byProvider: [],
	rows: [],
	cost: { perProvider: {}, total: 0 },
};

/** How each is found once it is there, and what shows it. */
const modal: [string, (open: boolean) => ReactElement][] = [
	[
		"a dialog of the app",
		(open) => (
			<ConfirmCloseDialog
				open={open}
				onSave={none}
				onDiscard={none}
				onCancel={none}
			/>
		),
	],
	[
		"a confirmation",
		(open) => (
			<ConfirmDialog
				open={open}
				title="t"
				body="b"
				confirmLabel="c"
				checkboxLabel="d"
				onConfirm={none}
				onCancel={none}
			/>
		),
	],
	[
		"a dialog made with Radix directly",
		(open) => (
			<Dialog.Root open={open}>
				<Dialog.Portal>
					<Dialog.Content aria-describedby={undefined}>
						<Dialog.Title>t</Dialog.Title>
					</Dialog.Content>
				</Dialog.Portal>
			</Dialog.Root>
		),
	],
	[
		"a menu",
		(open) => (
			<DropdownMenu open={open}>
				<DropdownMenuTrigger>m</DropdownMenuTrigger>
				<DropdownMenuContent>
					<DropdownMenuItem>i</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		),
	],
	[
		"the welcome tour",
		(open) =>
			anchored(
				TOUR_STEPS[0].anchorId,
				<TourOverlay
					steps={open ? TOUR_STEPS : []}
					stepIndex={0}
					onNext={none}
					onBack={none}
					onSkip={none}
				/>,
			),
	],
];

const floating: [string, string, ReactElement][] = [
	[
		"the session note, which a jump closes",
		"dialog",
		<NoteSheet open note="" onNoteChange={none} onClose={none} />,
	],
	[
		"a floating shell",
		"dialog",
		<FloatingShellPopover
			process={{ id: "p", label: "zsh", status: "running" } as never}
			session={{ id: "t" } as never}
			theme={{} as never}
			pinDisabled={false}
			onMinimize={none}
			onPin={none}
			onClose={none}
			onTitleChange={none}
		/>,
	],
	[
		"the usage popover",
		"dialog",
		<UsagePopover
			snapshot={
				{
					generatedAtMs: 0,
					scopes: { session: usage },
					seriesHourly: [],
					seriesDaily: [],
					config: {},
				} as never
			}
			onClose={none}
		/>,
	],
	[
		"a tooltip",
		"tooltip",
		<TooltipProvider>
			<Tooltip open>
				<TooltipTrigger>t</TooltipTrigger>
				<TooltipContent>c</TooltipContent>
			</Tooltip>
		</TooltipProvider>,
	],
];

describe("isModalOpen", () => {
	it.each(modal)("counts %s while it is open", (_, view) => {
		const { rerender } = render(view(false));
		expect(isModalOpen()).toBe(false);

		rerender(view(true));
		expect(isModalOpen()).toBe(true);

		rerender(view(false));
		expect(isModalOpen()).toBe(false);
	});

	it.each(["dialog", "menu"])("does not count a %s on its way out", (role) => {
		render(<div role={role} data-state="closed" />);
		expect(isModalOpen()).toBe(false);
	});

	it.each(floating)("does not count %s", (_, role, view) => {
		render(view);
		expect(screen.getAllByRole(role)).not.toEqual([]);
		expect(isModalOpen()).toBe(false);
	});

	it("does not count the preview of a comment", () => {
		render(
			<CommentMinimap
				comments={[comment]}
				totalLines={9}
				progress={{ total: 1, addressed: 0 } as never}
				onJump={none}
				onToggleAddressed={none}
			/>,
		);
		const flyout = screen.getByRole("dialog", { hidden: true });
		fireEvent.mouseEnter(flyout.parentElement!);
		expect(isModalOpen()).toBe(false);
	});

	it("counts a context menu until a press outside it", async () => {
		render(
			<ContextMenu>
				<ContextMenuTrigger>t</ContextMenuTrigger>
				<ContextMenuContent>
					<ContextMenuItem>i</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>,
		);
		fireEvent.contextMenu(screen.getByText("t"));
		expect(screen.getByRole("menu")).toBeInTheDocument();
		expect(isModalOpen()).toBe(true);
		// The menu listens for presses outside it from the next task on.
		await act(() => new Promise((resolve) => setTimeout(resolve)));

		fireEvent.pointerDown(document.body);
		expect(isModalOpen()).toBe(false);
	});

	it("does not count insights, a hint or a toast", async () => {
		render(
			anchored(
				COACHMARKS[0].anchorId,
				<ToastProvider>
					<InsightsOverlay
						mainColRef={{ current: null }}
						workspaces={[] as never}
						onClose={none}
						onDetach={none}
						onOpenSettings={none}
					/>
					<Coachmark coachmark={COACHMARKS[0]} onDismiss={none} />
				</ToastProvider>,
			),
		);
		notifyToast("said");
		expect(await screen.findByText("said")).toBeInTheDocument();
		expect(screen.getByTestId("coachmark")).toBeInTheDocument();
		expect(document.querySelector(".insights-overlay")).not.toBeNull();
		expect(isModalOpen()).toBe(false);
	});
});
