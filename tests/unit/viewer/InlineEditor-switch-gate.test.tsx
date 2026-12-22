import { createRef } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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

// Monaco drops a leading BOM from getValue(); the textarea already folds CRLF.
vi.mock("@monaco-editor/react", () => ({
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
		};
		queueMicrotask(() => props.onMount?.(handle));
		return (
			<textarea
				data-testid="monaco"
				defaultValue={props.value}
				onChange={(e) => props.onChange?.(e.target.value)}
			/>
		);
	},
}));

import {
	InlineEditor,
	type InlineEditorHandle,
} from "../../../src/features/viewer/components/InlineEditor";
import { files } from "../../../src/lib/desktop-client";
import { hasDirtyInlineEditors } from "../../../src/features/viewer/inline-editor-registry";

const openForEditMock = vi.mocked(files.openForEdit);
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
