import {
	hasInlineEditorsRegistered,
	runInlineEditorDirtyGate,
} from "../../viewer/inline-editor-registry.js";

/**
 * Runs `change` only if the dirty gate answers "proceed". Resolves to whether it ran.
 * With the default gate and no editor mounted there is nothing to ask, so the
 * change runs synchronously and stays in the caller's React batch (a terminal
 * spawned by the same keystroke must see the viewer already open).
 */
export function guardSubjectChange(
	change: () => void,
	gate?: () => Promise<"proceed" | "cancel">,
): Promise<boolean> {
	if (!gate && !hasInlineEditorsRegistered()) {
		change();
		return Promise.resolve(true);
	}
	return (async () => {
		if ((await (gate ?? runInlineEditorDirtyGate)()) !== "proceed") {
			return false;
		}
		change();
		return true;
	})();
}
