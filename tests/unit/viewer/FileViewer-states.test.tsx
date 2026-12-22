import {
	act,
	fireEvent,
	render,
	screen,
	waitFor,
} from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../src/lib/desktop-client", () => ({
	files: {
		openForEdit: vi.fn(),
		read: vi.fn(),
		readImage: vi.fn(),
		save: vi.fn(),
	},
	app: {
		setEditorDirty: vi.fn(() => Promise.resolve()),
		confirmClose: vi.fn(() => Promise.resolve()),
		onRequestClose: vi.fn(() => () => {}),
	},
}));

vi.mock("@monaco-editor/react", () => ({
	__esModule: true,
	default: () => <div data-testid="monaco" />,
}));

import { FileViewer } from "../../../src/features/viewer/components/FileViewer";
import { files } from "../../../src/lib/desktop-client";

const openForEdit = vi.mocked(files.openForEdit);
const read = vi.mocked(files.read);
const readImage = vi.mocked(files.readImage);

const base = {
	workspaceId: "ws-1",
	worktreeId: "wt-1",
	resolvedTheme: "dark" as const,
};

const NOT_FOUND_LINE =
	"It is not in this worktree. It may have been moved or deleted.";

function renderViewer(relativePath: string) {
	const onSearchFiles = vi.fn();
	const onClose = vi.fn();
	render(
		<FileViewer
			{...base}
			relativePath={relativePath}
			onSearchFiles={onSearchFiles}
			onClose={onClose}
		/>,
	);
	return { onSearchFiles, onClose };
}

async function expectNotFound(
	path: string,
	handlers: { onSearchFiles: () => void; onClose: () => void },
) {
	const title = await screen.findByText("File not found");
	expect(title).toHaveAttribute("data-tone", "error");
	const state = screen.getByTestId("viewer-state");
	expect(state).toHaveTextContent(path);
	expect(state).toHaveTextContent(NOT_FOUND_LINE);
	fireEvent.click(screen.getByRole("button", { name: "Search files ⌘P" }));
	fireEvent.click(screen.getByRole("button", { name: "Close" }));
	expect(handlers.onSearchFiles).toHaveBeenCalledTimes(1);
	expect(handlers.onClose).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("InlineEditor missing file", () => {
	it("shows File not found with Search files and Close", async () => {
		openForEdit.mockResolvedValue({ ok: false, reason: "not-found" });
		const handlers = renderViewer("src/gone.ts");
		await expectNotFound("src/gone.ts", handlers);
	});

	it("keeps today's message for other open failures", async () => {
		openForEdit.mockResolvedValue({ ok: false, reason: "too-large" });
		renderViewer("src/big.ts");
		expect(await screen.findByText("File too large to edit.")).toBeVisible();
		expect(screen.queryByTestId("viewer-state")).toBeNull();
	});
});

describe("InlineEditor loading", () => {
	it("names the file and where it is read from", () => {
		openForEdit.mockReturnValue(new Promise(() => {}));
		renderViewer("src/index.ts");
		const state = screen.getByTestId("viewer-state");
		expect(state).toHaveTextContent("Loading index.ts…");
		expect(state).toHaveTextContent("Reading from the worktree");
		expect(state).not.toHaveTextContent("src/");
	});
});

describe("MarkdownPreview missing file", () => {
	it("shows File not found with Search files and Close", async () => {
		read.mockResolvedValue({
			ok: false,
			path: "docs/gone.md",
			reason: { kind: "not-found" },
		});
		const handlers = renderViewer("docs/gone.md");
		await expectNotFound("docs/gone.md", handlers);
	});
});

describe("MarkdownPreview loading", () => {
	it("shows the basename, not the folder path", () => {
		read.mockReturnValue(new Promise(() => {}));
		renderViewer("docs/guide/intro.md");
		const state = screen.getByTestId("viewer-state");
		expect(state).toHaveTextContent("Loading intro.md…");
		expect(state).toHaveTextContent("Reading from the worktree");
		expect(state).not.toHaveTextContent("docs/guide/");
	});
});

describe("ImagePreview missing file", () => {
	it("shows File not found with Search files and Close", async () => {
		readImage.mockResolvedValue({ ok: false, reason: { kind: "not-found" } });
		const handlers = renderViewer("assets/gone.png");
		await expectNotFound("assets/gone.png", handlers);
	});

	it("shows the basename while the read is pending", () => {
		readImage.mockReturnValue(new Promise(() => {}));
		renderViewer("assets/logo.png");
		const state = screen.getByTestId("viewer-state");
		expect(state).toHaveTextContent("Loading logo.png…");
		expect(state).toHaveTextContent("Reading from the worktree");
	});

	it("keeps today's text for other image failures", async () => {
		readImage.mockResolvedValue({
			ok: false,
			reason: { kind: "not-image" },
		});
		renderViewer("assets/odd.png");
		expect(await screen.findByText("Not a previewable image.")).toBeVisible();
		expect(screen.queryByTestId("viewer-state")).toBeNull();
	});
});

describe("FileViewer markdown toggle label", () => {
	it("reads Preview and Edit source; Edit source mounts the editor", async () => {
		read.mockResolvedValue({
			ok: true,
			view: { path: "README.md", content: "# Hi\n", language: "markdown" },
		});
		openForEdit.mockReturnValue(new Promise(() => {}));
		renderViewer("README.md");
		expect(screen.getByRole("button", { name: "Preview" })).toBeVisible();
		fireEvent.click(screen.getByRole("button", { name: "Edit source" }));
		expect(screen.getByRole("button", { name: "Edit source" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(openForEdit).toHaveBeenCalledWith("ws-1", "wt-1", "README.md");
	});
});

type Reveal = NonNullable<
	import("../../../shared/models/worktree-session").WorktreeSession["pendingReveal"]
>;
const reveal = (over: Partial<Reveal> = {}): Reveal => ({
	relativePath: "README.md",
	line: 4,
	capturedAt: 1,
	keepFocus: true,
	...over,
});

// h1 on line 1, paragraph on 3-4, paragraph on 6.
const DOC = "# Title\n\nalpha\nbeta\n\ngamma\n";

function mdResult(content = DOC) {
	return {
		ok: true as const,
		view: { path: "README.md", content, language: "markdown" },
	};
}

// Mirrors the host: the consume action clears the reveal.
function Harness(props: {
	initial: Reveal | null;
	onConsume: () => void;
	relativePath?: string;
	api?: { set?: (r: Reveal | null) => void };
}) {
	const [pending, setPending] = useState<Reveal | null>(props.initial);
	if (props.api) props.api.set = setPending;
	return (
		<FileViewer
			{...base}
			relativePath={props.relativePath ?? "README.md"}
			pendingReveal={pending}
			onConsumePendingReveal={() => {
				props.onConsume();
				setPending(null);
			}}
			onSearchFiles={vi.fn()}
			onClose={vi.fn()}
		/>
	);
}

describe("FileViewer reveal on markdown", () => {
	const scrollIntoView = vi.fn();
	beforeEach(() => {
		scrollIntoView.mockReset();
		Element.prototype.scrollIntoView = scrollIntoView;
	});
	const scrolledBlock = () =>
		(scrollIntoView.mock.contexts[0] as HTMLElement).textContent;

	it("waits for the read, scrolls the block holding the line once, keeps focus", async () => {
		let settle: (v: ReturnType<typeof mdResult>) => void = () => {};
		read.mockReturnValue(
			new Promise((resolve) => {
				settle = resolve as typeof settle;
			}),
		);
		const onConsume = vi.fn();
		const outside = document.createElement("button");
		document.body.appendChild(outside);
		outside.focus();
		render(<Harness initial={reveal({ line: 4 })} onConsume={onConsume} />);
		expect(screen.getByTestId("viewer-state")).toHaveTextContent("Loading");
		expect(scrollIntoView).not.toHaveBeenCalled();
		expect(onConsume).not.toHaveBeenCalled();
		expect(screen.queryByTestId("monaco")).toBeNull();

		await act(async () => settle(mdResult()));
		await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
		expect(screen.queryByTestId("monaco")).toBeNull();
		expect(scrollIntoView).toHaveBeenCalledTimes(1);
		expect(scrollIntoView).toHaveBeenCalledWith({ block: "center" });
		expect(scrolledBlock()).toBe("alpha\nbeta");
		expect(document.activeElement).toBe(outside);
		outside.remove();
	});

	it("a line between blocks picks the block before it; past the end picks the last", async () => {
		read.mockResolvedValue(mdResult());
		const between = render(
			<Harness initial={reveal({ line: 5 })} onConsume={vi.fn()} />,
		);
		await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
		expect(scrolledBlock()).toBe("alpha\nbeta");
		between.unmount();

		scrollIntoView.mockReset();
		render(<Harness initial={reveal({ line: 99 })} onConsume={vi.fn()} />);
		await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
		expect(scrolledBlock()).toBe("gamma");
	});

	it("Edit source afterwards mounts the editor without a second scroll or consume", async () => {
		read.mockResolvedValue(mdResult());
		openForEdit.mockReturnValue(new Promise(() => {}));
		const onConsume = vi.fn();
		render(<Harness initial={reveal()} onConsume={onConsume} />);
		await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
		fireEvent.click(screen.getByRole("button", { name: "Edit source" }));
		expect(openForEdit).toHaveBeenCalled();
		expect(scrollIntoView).toHaveBeenCalledTimes(1);
		expect(onConsume).toHaveBeenCalledTimes(1);
	});

	it("a reveal for another file is ignored", async () => {
		read.mockResolvedValue(mdResult());
		const onConsume = vi.fn();
		render(
			<Harness
				initial={reveal({ relativePath: "OTHER.md" })}
				onConsume={onConsume}
			/>,
		);
		await screen.findByText(/alpha/);
		expect(scrollIntoView).not.toHaveBeenCalled();
		expect(onConsume).not.toHaveBeenCalled();
	});

	it("code-nav jump into markdown stays in preview", async () => {
		read.mockResolvedValue(mdResult());
		const onConsume = vi.fn();
		render(
			<Harness
				initial={reveal({ keepFocus: undefined, line: 6, column: 2 })}
				onConsume={onConsume}
			/>,
		);
		await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
		expect(scrolledBlock()).toBe("gamma");
		expect(screen.queryByTestId("monaco")).toBeNull();
		expect(openForEdit).not.toHaveBeenCalled();
	});

	it("an image with a pending reveal consumes it once and stays on the image", async () => {
		readImage.mockReturnValue(new Promise(() => {}));
		const onConsume = vi.fn();
		render(
			<Harness
				relativePath="assets/logo.png"
				initial={reveal({ relativePath: "assets/logo.png" })}
				onConsume={onConsume}
			/>,
		);
		await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
		expect(screen.getByTestId("viewer-state")).toHaveTextContent("logo.png");
		expect(screen.queryByTestId("monaco")).toBeNull();
	});

	describe("a terminal open resets the same Markdown file to preview", () => {
		async function inEditorView() {
			read.mockResolvedValue(mdResult());
			openForEdit.mockResolvedValue({
				ok: true,
				content: DOC,
				mtimeMs: 1,
			});
			const onConsume = vi.fn();
			const api: { set?: (r: Reveal | null) => void } = {};
			render(<Harness initial={null} onConsume={onConsume} api={api} />);
			await screen.findByText(/alpha/);
			fireEvent.click(screen.getByRole("button", { name: "Edit source" }));
			await screen.findByTestId("monaco");
			return { onConsume, api };
		}

		it("without a line: preview, no editor, scrolled to the top, consumed", async () => {
			const { onConsume, api } = await inEditorView();
			act(() => api.set?.(reveal({ line: null, resetMarkdownView: true })));
			await screen.findByText(/alpha/);
			expect(screen.queryByTestId("monaco")).toBeNull();
			await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
			expect(
				(document.querySelector(".shell-md-preview") as HTMLElement).scrollTop,
			).toBe(0);
		});

		it("with a line: preview and the block holding it scrolled once", async () => {
			const { onConsume, api } = await inEditorView();
			act(() => api.set?.(reveal({ line: 6, resetMarkdownView: true })));
			await waitFor(() => expect(onConsume).toHaveBeenCalledTimes(1));
			expect(screen.queryByTestId("monaco")).toBeNull();
			expect(scrollIntoView).toHaveBeenCalledTimes(1);
			expect(scrolledBlock()).toBe("gamma");
		});

		it("without resetMarkdownView (code-nav) the editor stays mounted", async () => {
			const { api } = await inEditorView();
			act(() => api.set?.(reveal({ line: 6, keepFocus: undefined })));
			expect(screen.getByTestId("monaco")).toBeVisible();
			expect(scrollIntoView).not.toHaveBeenCalled();
		});
	});
});
