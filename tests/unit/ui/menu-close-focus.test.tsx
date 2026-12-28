import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
import { runJump, setFocusToCome } from "../../../src/lib/last-jump";

type Props = { onCloseAutoFocus?: (event: Event) => void };

const terminal = (terminalSessionId: string) => (
	<div data-terminal-session-id={terminalSessionId}>
		<textarea aria-label={terminalSessionId} />
	</div>
);
const inTerminal = (terminalSessionId: string) =>
	screen.getByLabelText(terminalSessionId);

const opener = () => screen.getByText("open");
const menus: [string, (props: Props) => React.ReactNode, () => void][] = [
	[
		"a dropdown menu",
		(props) => (
			<DropdownMenu>
				<DropdownMenuTrigger>open</DropdownMenuTrigger>
				<DropdownMenuContent {...props}>
					<DropdownMenuItem>item</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		),
		() => fireEvent.keyDown(opener(), { key: "Enter" }),
	],
	[
		"a context menu",
		(props) => (
			<ContextMenu>
				<ContextMenuTrigger asChild>
					<button type="button">open</button>
				</ContextMenuTrigger>
				<ContextMenuContent {...props}>
					<ContextMenuItem>item</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>
		),
		() => fireEvent.contextMenu(opener()),
	],
];

describe.each(menus)("%s that has closed", (_, view, press) => {
	const open = async (props: Props = {}) => {
		render(
			<>
				{view(props)}
				{terminal("t1")}
				{terminal("t2")}
			</>,
		);
		opener().focus();
		press();
		const item = await screen.findByRole("menuitem");
		await waitFor(() =>
			expect(screen.getByRole("menu")).toContainElement(
				document.activeElement as HTMLElement,
			),
		);
		return item;
	};
	const escape = () =>
		fireEvent.keyDown(document.activeElement!, { key: "Escape" });
	/** Radix moves the focus in a task of its own, after the menu has gone. */
	const closed = async () => {
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		await new Promise((done) => setTimeout(done, 20));
	};

	const jump = (terminalSessionId?: string, end = () => {}) =>
		runJump(async (arrive) => {
			arrive(terminalSessionId);
			end();
		});

	beforeEach(() => jump("t1"));

	it("leaves the focus with the terminal that a jump went to meanwhile", async () => {
		await open();

		escape();
		await jump("t1", () => inTerminal("t1").focus());
		await closed();

		expect(document.activeElement).toBe(inTerminal("t1"));
	});

	it("does not take it while the terminal of a jump is still to get it", async () => {
		await open();

		escape();
		await jump("t1", () => setFocusToCome(true));
		await closed();
		setFocusToCome(false);

		expect(document.activeElement).toBe(document.body);
	});

	it.each<[string, (item: HTMLElement) => void]>([
		["Escape", escape],
		["an item", (item) => fireEvent.click(item)],
	])("gives it back to its opener after %s", async (_, close) => {
		const item = await open();

		close(item);
		await closed();

		expect(document.activeElement).toBe(opener());
	});

	it("gives it back also from a terminal that an item has started", async () => {
		const item = await open();

		fireEvent.click(item);
		inTerminal("t2").focus();
		await closed();

		expect(document.activeElement).toBe(opener());
	});

	it("gives it back if the jump went to a session", async () => {
		await open();

		escape();
		await jump();
		await closed();

		expect(document.activeElement).toBe(opener());
	});

	it("asks its caller, who can send it somewhere else", async () => {
		const onCloseAutoFocus = vi.fn((event: Event) => {
			event.preventDefault();
			inTerminal("t2").focus();
		});
		await open({ onCloseAutoFocus });

		escape();
		await closed();

		expect(onCloseAutoFocus).toHaveBeenCalledOnce();
		expect(document.activeElement).toBe(inTerminal("t2"));
	});
});
