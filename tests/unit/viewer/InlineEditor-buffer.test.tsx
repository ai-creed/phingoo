import { createRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/lib/desktop-client", () => ({
	files: {
		openForEdit: vi.fn(),
		read: vi.fn(),
		save: vi.fn(),
	},
	app: {
		setEditorDirty: vi.fn(() => Promise.resolve()),
	},
}));

const hoisted = vi.hoisted(() => ({
	revealLineInCenter: null as unknown as ReturnType<typeof vi.fn>,
}));

// Monaco drops a leading BOM from getValue(); the textarea already folds CRLF.
vi.mock("@monaco-editor/react", async () => {
	const { useEffect } = await import("react");
	return {
		__esModule: true,
		default: (props: {
			value: string;
			onChange?: (v: string) => void;
			onMount?: (editor: unknown) => void;
		}) => {
			const el = () =>
				document.querySelector(
					"[data-testid=monaco]",
				) as HTMLTextAreaElement | null;
			const handle = {
				getValue: () => (el()?.value ?? props.value).replace(/^\uFEFF/, ""),
				setValue: (v: string) => {
					const node = el();
					if (node) node.value = v;
					props.onChange?.(v);
				},
				revealLineInCenter: hoisted.revealLineInCenter,
			};
			// Like the real wrapper, a new value prop replaces the model text.
			useEffect(() => {
				const node = el();
				if (node && node.value !== props.value) node.value = props.value;
			}, [props.value]);
			queueMicrotask(() => props.onMount?.(handle));
			return (
				<textarea
					data-testid="monaco"
					data-value-prop={props.value}
					defaultValue={props.value}
					onChange={(e) => props.onChange?.(e.target.value)}
				/>
			);
		},
	};
});

import {
	InlineEditor,
	type InlineEditorHandle,
} from "../../../src/features/viewer/components/InlineEditor";
import { files } from "../../../src/lib/desktop-client";
import { hasDirtyInlineEditors } from "../../../src/features/viewer/inline-editor-registry";

const openForEditMock = vi.mocked(files.openForEdit);
const readMock = vi.mocked(files.read);
const saveMock = vi.mocked(files.save);

const base = {
	workspaceId: "ws-1",
	worktreeId: "wt-1",
	resolvedTheme: "dark" as const,
};

function loads(content: string, mtimeMs = 100) {
	openForEditMock.mockResolvedValueOnce({ ok: true, content, mtimeMs });
}

async function mountDirty(relativePath = "NOTES.md") {
	loads("hello");
	const ref = createRef<InlineEditorHandle>();
	const view = render(
		<InlineEditor {...base} relativePath={relativePath} ref={ref} />,
	);
	const ta = (await screen.findByTestId("monaco")) as HTMLTextAreaElement;
	fireEvent.change(ta, { target: { value: "hello x" } });
	return { ref, view };
}

function ask(ref: React.RefObject<InlineEditorHandle | null>) {
	let p!: Promise<"proceed" | "cancel">;
	act(() => {
		p = ref.current!.requestSwitch();
	});
	return p;
}

beforeEach(() => {
	vi.clearAllMocks();
	openForEditMock.mockReset();
	readMock.mockReset();
	saveMock.mockReset();
	hoisted.revealLineInCenter = vi.fn();
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("InlineEditor: one unsaved-changes prompt at a time", () => {
	it("a request made while the prompt is open is cancelled and the first still gets its answer", async () => {
		const { ref } = await mountDirty();
		const first = ask(ref);
		const second = ask(ref);
		await expect(second).resolves.toBe("cancel");
		fireEvent.click(await screen.findByRole("button", { name: /cancel/i }));
		await expect(first).resolves.toBe("cancel");
	});

	it("the first request proceeds on Discard even after a second request arrived", async () => {
		const { ref } = await mountDirty();
		const first = ask(ref);
		void ask(ref);
		fireEvent.click(await screen.findByRole("button", { name: /discard/i }));
		await expect(first).resolves.toBe("proceed");
	});

	it("answers cancel when the file changes under an open prompt", async () => {
		const { ref, view } = await mountDirty();
		const pending = ask(ref);
		await screen.findByRole("button", { name: /discard/i });
		loads("other");
		view.rerender(<InlineEditor {...base} relativePath="OTHER.md" ref={ref} />);
		await expect(pending).resolves.toBe("cancel");
	});

	it("answers cancel when the editor unmounts under an open prompt", async () => {
		const { ref, view } = await mountDirty();
		const pending = ask(ref);
		await screen.findByRole("button", { name: /discard/i });
		view.unmount();
		await expect(pending).resolves.toBe("cancel");
	});
});

describe("InlineEditor: text Monaco normalizes is not an edit", () => {
	it("an untouched file with a BOM is clean and does not prompt", async () => {
		loads("\uFEFFhello\n");
		const ref = createRef<InlineEditorHandle>();
		render(<InlineEditor {...base} relativePath="a.json" ref={ref} />);
		await screen.findByTestId("monaco");
		await act(async () => {});
		expect(hasDirtyInlineEditors()).toBe(false);
		await expect(ref.current!.requestSwitch()).resolves.toBe("proceed");
	});

	it("an untouched file with mixed line endings is clean", async () => {
		loads("one\r\ntwo\nthree\r\n");
		const ref = createRef<InlineEditorHandle>();
		render(<InlineEditor {...base} relativePath="a.ts" ref={ref} />);
		await screen.findByTestId("monaco");
		await act(async () => {});
		expect(hasDirtyInlineEditors()).toBe(false);
		await expect(ref.current!.requestSwitch()).resolves.toBe("proceed");
	});

	it("saving an edited BOM file writes the BOM back", async () => {
		loads("\uFEFFhello");
		saveMock.mockResolvedValueOnce({ ok: true, mtimeMs: 200 });
		render(<InlineEditor {...base} relativePath="a.json" />);
		const ta = (await screen.findByTestId("monaco")) as HTMLTextAreaElement;
		await act(async () => {});
		fireEvent.change(ta, { target: { value: "\uFEFFhello x" } });
		fireEvent.click(await screen.findByRole("button", { name: /save/i }));
		await vi.waitFor(() => expect(saveMock).toHaveBeenCalled());
		expect(saveMock.mock.calls[0][0].content).toBe("\uFEFFhello x");
		await vi.waitFor(() => expect(hasDirtyInlineEditors()).toBe(false));
	});
});

describe("InlineEditor: an open file follows the disk", () => {
	const monaco = () => screen.getByTestId("monaco") as HTMLTextAreaElement;

	it("a refresh re-reads a clean file and shows the new text", async () => {
		loads("old");
		const view = render(
			<InlineEditor {...base} relativePath="a.ts" reloadKey={0} />,
		);
		await screen.findByTestId("monaco");
		loads("new", 200);
		view.rerender(<InlineEditor {...base} relativePath="a.ts" reloadKey={1} />);
		await vi.waitFor(() => expect(monaco().value).toBe("new"));
		expect(hasDirtyInlineEditors()).toBe(false);
	});

	it("a refresh saves against the new mtime", async () => {
		loads("old", 100);
		const view = render(
			<InlineEditor {...base} relativePath="a.ts" reloadKey={0} />,
		);
		await screen.findByTestId("monaco");
		loads("new", 200);
		view.rerender(<InlineEditor {...base} relativePath="a.ts" reloadKey={1} />);
		await vi.waitFor(() => expect(monaco().value).toBe("new"));
		saveMock.mockResolvedValueOnce({ ok: true, mtimeMs: 300 });
		fireEvent.change(monaco(), { target: { value: "new x" } });
		fireEvent.click(await screen.findByRole("button", { name: /save/i }));
		await vi.waitFor(() => expect(saveMock).toHaveBeenCalled());
		expect(saveMock.mock.calls[0][0].expectedMtimeMs).toBe(200);
	});

	it("a refresh leaves unsaved text alone and does not read", async () => {
		loads("old");
		const view = render(
			<InlineEditor {...base} relativePath="a.ts" reloadKey={0} />,
		);
		await screen.findByTestId("monaco");
		fireEvent.change(monaco(), { target: { value: "old typed" } });
		openForEditMock.mockClear();
		view.rerender(<InlineEditor {...base} relativePath="a.ts" reloadKey={1} />);
		await act(async () => {});
		expect(openForEditMock).not.toHaveBeenCalled();
		expect(monaco().value).toBe("old typed");
	});

	it("a refresh re-reads a read-only file", async () => {
		const view = (key: number) => (
			<InlineEditor {...base} relativePath="a.bin.txt2" reloadKey={key} />
		);
		readMock.mockResolvedValueOnce({
			ok: true,
			view: { path: "a.bin.txt2", content: "old", language: "plaintext" },
		});
		const r = render(view(0));
		await screen.findByTestId("monaco");
		readMock.mockResolvedValueOnce({
			ok: true,
			view: { path: "a.bin.txt2", content: "new", language: "plaintext" },
		});
		r.rerender(view(1));
		await vi.waitFor(() => expect(readMock).toHaveBeenCalledTimes(2));
	});

	it("a new reveal for the open file re-reads it first, then reveals in the new text", async () => {
		const now = vi.spyOn(Date, "now").mockReturnValue(1000);
		loads("old");
		const consume = vi.fn();
		const view = render(<InlineEditor {...base} relativePath="a.ts" />);
		await screen.findByTestId("monaco");
		now.mockReturnValue(3000);
		let finish!: (r: { ok: true; content: string; mtimeMs: number }) => void;
		openForEditMock.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		view.rerender(
			<InlineEditor
				{...base}
				relativePath="a.ts"
				pendingReveal={{
					relativePath: "a.ts",
					line: 80,
					capturedAt: 2000,
					keepFocus: true,
				}}
				onConsumePendingReveal={consume}
			/>,
		);
		await act(async () => {});
		expect(hoisted.revealLineInCenter).not.toHaveBeenCalled();
		await act(async () => {
			finish({ ok: true, content: "new", mtimeMs: 200 });
		});
		await vi.waitFor(() =>
			expect(hoisted.revealLineInCenter).toHaveBeenCalledWith(80),
		);
		expect(monaco().value).toBe("new");
		expect(consume).toHaveBeenCalledTimes(1);
	});
});

describe("typed text is not handed back to the editor", () => {
	beforeEach(() => {
		openForEditMock.mockReset();
		readMock.mockReset();
		saveMock.mockReset();
	});

	// The wrapper replaces the whole model with a changed value prop. A prop that
	// is one keystroke behind would overwrite the newer text and move the cursor.
	it("keeps the value prop at the loaded text while the user types", async () => {
		await mountDirty();
		const ta = screen.getByTestId("monaco") as HTMLTextAreaElement;
		expect(ta.value).toBe("hello x");
		expect(ta.dataset.valueProp).toBe("hello");
		expect(screen.getByTestId("editor-dirty-bar")).toBeTruthy();
	});

	it("discard still puts the loaded text back", async () => {
		await mountDirty();
		fireEvent.click(screen.getByRole("button", { name: /discard/i }));
		const ta = screen.getByTestId("monaco") as HTMLTextAreaElement;
		expect(ta.value).toBe("hello");
		expect(screen.queryByTestId("editor-dirty-bar")).toBeNull();
	});
});
