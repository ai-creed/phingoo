import { act, render, waitFor } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/lib/desktop-client", () => ({
	files: { openForEdit: vi.fn(), read: vi.fn(), save: vi.fn() },
	app: {
		setEditorDirty: vi.fn(() => Promise.resolve()),
		confirmClose: vi.fn(() => Promise.resolve()),
		onRequestClose: vi.fn(() => () => {}),
	},
}));

const hoisted = vi.hoisted(() => ({
	// One entry per Monaco mount; the test decides when each one fires.
	mounts: [] as Array<(editor: unknown) => void>,
}));

vi.mock("@monaco-editor/react", () => ({
	__esModule: true,
	default: (props: {
		onMount?: (editor: unknown, monaco: unknown) => void;
	}) => {
		const latest = useRef(props.onMount);
		latest.current = props.onMount;
		useEffect(() => {
			hoisted.mounts.push((editor) => latest.current?.(editor, {}));
		}, []);
		return <div data-testid="monaco" />;
	},
}));

import { InlineEditor } from "../../../src/features/viewer/components/InlineEditor";
import { files } from "../../../src/lib/desktop-client";

const openForEdit = vi.mocked(files.openForEdit);

type Fake = {
	revealLineInCenter: ReturnType<typeof vi.fn>;
	setPosition: ReturnType<typeof vi.fn>;
	focus: ReturnType<typeof vi.fn>;
	updateOptions: ReturnType<typeof vi.fn>;
};
const fakeEditor = (): Fake => ({
	revealLineInCenter: vi.fn(),
	setPosition: vi.fn(),
	focus: vi.fn(),
	updateOptions: vi.fn(),
});

const base = {
	workspaceId: "ws-1",
	worktreeId: "wt-1",
	resolvedTheme: "dark" as const,
};
const okRead = (content = "x") => ({
	ok: true as const,
	content,
	mtimeMs: 1,
});
const reveal = (over: Record<string, unknown> = {}) => ({
	relativePath: "a.ts",
	line: 58 as number | null,
	capturedAt: 1,
	...over,
});

beforeEach(() => {
	vi.clearAllMocks();
	hoisted.mounts.length = 0;
});

async function mountLoaded(path: string, editor: Fake) {
	await waitFor(() => expect(hoisted.mounts.length).toBeGreaterThan(0));
	act(() => hoisted.mounts[hoisted.mounts.length - 1](editor));
	expect(path).toBeTruthy();
}

describe("InlineEditor reveal", () => {
	it("reveal without focus", async () => {
		openForEdit.mockResolvedValue(okRead());
		const editor = fakeEditor();
		const consume = vi.fn();
		render(
			<InlineEditor
				{...base}
				relativePath="a.ts"
				pendingReveal={reveal({ column: 7, keepFocus: true })}
				onConsumePendingReveal={consume}
			/>,
		);
		await mountLoaded("a.ts", editor);
		await waitFor(() => expect(consume).toHaveBeenCalledTimes(1));
		expect(editor.revealLineInCenter).toHaveBeenCalledWith(58);
		expect(editor.setPosition).toHaveBeenCalledWith({
			lineNumber: 58,
			column: 7,
		});
		expect(editor.focus).not.toHaveBeenCalled();
	});

	it("code-nav reveal (no keepFocus) still focuses", async () => {
		openForEdit.mockResolvedValue(okRead());
		const editor = fakeEditor();
		const consume = vi.fn();
		render(
			<InlineEditor
				{...base}
				relativePath="a.ts"
				pendingReveal={reveal({ column: 7 })}
				onConsumePendingReveal={consume}
			/>,
		);
		await mountLoaded("a.ts", editor);
		await waitFor(() => expect(consume).toHaveBeenCalledTimes(1));
		expect(editor.focus).toHaveBeenCalledTimes(1);
	});

	it("reveal waits for the matching file", async () => {
		const editor = fakeEditor();
		const consume = vi.fn();
		openForEdit.mockResolvedValueOnce(okRead("a"));
		const view = render(<InlineEditor {...base} relativePath="a.ts" />);
		await mountLoaded("a.ts", editor);

		let settleB: (v: ReturnType<typeof okRead>) => void = () => {};
		openForEdit.mockReturnValueOnce(
			new Promise((resolve) => {
				settleB = resolve as typeof settleB;
			}),
		);
		view.rerender(
			<InlineEditor
				{...base}
				relativePath="b.ts"
				pendingReveal={reveal({ relativePath: "b.ts", keepFocus: true })}
				onConsumePendingReveal={consume}
			/>,
		);
		expect(editor.revealLineInCenter).not.toHaveBeenCalled();
		expect(consume).not.toHaveBeenCalled();

		await act(async () => settleB(okRead("b")));
		const editorB = fakeEditor();
		await waitFor(() => expect(hoisted.mounts.length).toBe(2));
		act(() => hoisted.mounts[1](editorB));
		await waitFor(() => expect(consume).toHaveBeenCalledTimes(1));
		expect(editorB.revealLineInCenter).toHaveBeenCalledTimes(1);
		expect(editorB.revealLineInCenter).toHaveBeenCalledWith(58);
		expect(editorB.focus).not.toHaveBeenCalled();
		expect(editor.revealLineInCenter).not.toHaveBeenCalled();
	});

	it("reveal waits for the matching mounted editor", async () => {
		const eA = fakeEditor();
		const eB = fakeEditor();
		const consume = vi.fn();
		openForEdit.mockResolvedValueOnce(okRead("a"));
		const view = render(<InlineEditor {...base} relativePath="a.ts" />);
		await mountLoaded("a.ts", eA);

		openForEdit.mockResolvedValueOnce(okRead("b"));
		view.rerender(
			<InlineEditor
				{...base}
				relativePath="b.ts"
				pendingReveal={reveal({ relativePath: "b.ts" })}
				onConsumePendingReveal={consume}
			/>,
		);
		await waitFor(() => expect(hoisted.mounts.length).toBe(2));
		expect(eA.revealLineInCenter).not.toHaveBeenCalled();
		expect(consume).not.toHaveBeenCalled();

		act(() => hoisted.mounts[1](eB));
		await waitFor(() => expect(consume).toHaveBeenCalledTimes(1));
		expect(eB.revealLineInCenter).toHaveBeenCalledTimes(1);
		expect(eB.revealLineInCenter).toHaveBeenCalledWith(58);
		expect(eA.revealLineInCenter).not.toHaveBeenCalled();
	});

	it("a reveal for another file is ignored", async () => {
		openForEdit.mockResolvedValue(okRead());
		const editor = fakeEditor();
		const consume = vi.fn();
		render(
			<InlineEditor
				{...base}
				relativePath="b.ts"
				pendingReveal={reveal({ relativePath: "a.ts" })}
				onConsumePendingReveal={consume}
			/>,
		);
		await mountLoaded("b.ts", editor);
		expect(editor.revealLineInCenter).not.toHaveBeenCalled();
		expect(consume).not.toHaveBeenCalled();
	});

	it("a reveal without a line is consumed without revealing", async () => {
		openForEdit.mockResolvedValue(okRead());
		const editor = fakeEditor();
		const consume = vi.fn();
		render(
			<InlineEditor
				{...base}
				relativePath="a.ts"
				pendingReveal={reveal({ line: null, keepFocus: true })}
				onConsumePendingReveal={consume}
			/>,
		);
		await mountLoaded("a.ts", editor);
		await waitFor(() => expect(consume).toHaveBeenCalledTimes(1));
		expect(editor.revealLineInCenter).not.toHaveBeenCalled();
		expect(editor.setPosition).not.toHaveBeenCalled();
	});
});
