import { fireEvent, render, screen } from "@testing-library/react";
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
	await screen.findByText("File not found");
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
