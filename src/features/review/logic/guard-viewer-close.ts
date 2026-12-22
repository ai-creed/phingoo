import { hasDirtyInlineEditors } from "../../viewer/inline-editor-registry.js";
import { guardSubjectChange } from "./guard-subject-change.js";

let pending = false;

/**
 * Closing the viewer unmounts the inline editor, so it goes through the same
 * dirty gate as a subject change. A clean editor closes in the caller's batch:
 * an awaited close would land after the PTY fit that the same frame schedules.
 * While a prompt is open, further close requests (a second ⌘J or Esc) are
 * dropped so the gate is asked once.
 */
export function guardViewerClose(close: () => void): void {
	if (pending) return;
	if (!hasDirtyInlineEditors()) {
		close();
		return;
	}
	pending = true;
	void guardSubjectChange(close).finally(() => {
		pending = false;
	});
}

guardViewerClose.pending = (): boolean => pending;
