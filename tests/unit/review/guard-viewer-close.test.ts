import { afterEach, describe, expect, it, vi } from "vitest";
import {
	__resetInlineEditorRegistry,
	registerInlineEditor,
} from "../../../src/features/viewer/inline-editor-registry";
import { guardViewerClose } from "../../../src/features/review/logic/guard-viewer-close";

const ids = { workspaceId: "ws", worktreeId: "wt", relativePath: "a.ts" };

function editor(dirty: boolean) {
	let resolve: (answer: "proceed" | "cancel") => void = () => {};
	const requestSwitch = vi.fn(
		() =>
			new Promise<"proceed" | "cancel">((r) => {
				if (!dirty) r("proceed");
				else resolve = r;
			}),
	);
	registerInlineEditor(ids, { requestSwitch, isDirty: () => dirty });
	return { requestSwitch, answer: (a: "proceed" | "cancel") => resolve(a) };
}

describe("guardViewerClose", () => {
	afterEach(() => __resetInlineEditorRegistry());

	it("closes at once when no editor is mounted", () => {
		const close = vi.fn();
		guardViewerClose(close);
		expect(close).toHaveBeenCalledTimes(1);
	});

	it("closes at once, without asking, when the mounted editor is clean", () => {
		const { requestSwitch } = editor(false);
		const close = vi.fn();
		guardViewerClose(close);
		expect(close).toHaveBeenCalledTimes(1);
		expect(requestSwitch).not.toHaveBeenCalled();
	});

	it("asks a dirty editor and stays open on Cancel", async () => {
		const e = editor(true);
		const close = vi.fn();
		guardViewerClose(close);
		expect(close).not.toHaveBeenCalled();
		expect(e.requestSwitch).toHaveBeenCalledTimes(1);
		e.answer("cancel");
		await vi.waitFor(() => expect(guardViewerClose.pending()).toBe(false));
		expect(close).not.toHaveBeenCalled();
	});

	it("closes after the dirty editor answers proceed (Save or Discard)", async () => {
		const e = editor(true);
		const close = vi.fn();
		guardViewerClose(close);
		e.answer("proceed");
		await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
		await vi.waitFor(() => expect(guardViewerClose.pending()).toBe(false));
	});

	it("asks once while a prompt is open: a second close request is ignored", async () => {
		const e = editor(true);
		const close = vi.fn();
		guardViewerClose(close);
		guardViewerClose(close);
		expect(e.requestSwitch).toHaveBeenCalledTimes(1);
		e.answer("proceed");
		await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
		await vi.waitFor(() => expect(guardViewerClose.pending()).toBe(false));
		expect(close).toHaveBeenCalledTimes(1);
	});
});
