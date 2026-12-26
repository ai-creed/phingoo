import type { PluginSnapshot } from "../../../../shared/models/ecosystem-plugin.js";
import type { PluginRegistry } from "../../plugin-registry.js";
import type { AutoRunsService } from "./auto-runs-service.js";

/** Returns the function that stops following. */
export function followWhisperStatus(
	registry: Pick<PluginRegistry, "idle" | "snapshots" | "onSnapshots">,
	service: Pick<AutoRunsService, "setPluginStatus">,
): () => void {
	let off: (() => void) | undefined;
	let stopped = false;
	const feed = (snapshots: PluginSnapshot[]) =>
		service.setPluginStatus(
			snapshots.find((snapshot) => snapshot.id === "whisper")?.status ?? {
				state: "not-installed",
			},
		);
	// Subscribing sooner would report whisper as not installed while the first
	// round is still probing another plugin.
	const start = () => {
		if (stopped) return;
		feed(registry.snapshots());
		off = registry.onSnapshots(feed);
	};
	void registry.idle().then(start, start);
	return () => {
		stopped = true;
		off?.();
	};
}
