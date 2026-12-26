import { useEffect, useState } from "react";
import type { AutoRunPeekEvent } from "../../../../shared/contracts/auto-runs";

const HELD_BYTES = 256 * 1024;

type Sink = (event: AutoRunPeekEvent) => void;
export type PeekStream = { attach(agent: string, sink: Sink): () => void };

type Held = { events: AutoRunPeekEvent[]; bytes: number };

const lengthOf = (event: AutoRunPeekEvent) =>
	"bytes" in event ? event.bytes.length : 0;

/** Cuts the oldest bytes, so a pane that is never drawn does not grow. */
function trim(held: Held): void {
	const { events } = held;
	for (let i = 0; held.bytes > HELD_BYTES; ) {
		const event = events[i];
		if (!("bytes" in event)) return;
		const cut = Math.min(held.bytes - HELD_BYTES, event.bytes.length);
		held.bytes -= cut;
		// The first stays even when empty: it is what clears the screen.
		if (i > 0 && cut === event.bytes.length) {
			events.splice(i, 1);
		} else {
			events[i] = { ...event, bytes: event.bytes.subarray(cut) };
			i++;
		}
	}
}

function createPeekStore() {
	// Each agent's events since its last one that was not an append.
	const held = new Map<string, Held>();
	const sinks = new Map<string, Set<Sink>>();
	return {
		push(event: AutoRunPeekEvent): void {
			const { agent } = event;
			let of = held.get(agent);
			if (event.kind === "append") {
				if (of?.events[0].kind !== "reset") return;
				of.events.push(event);
				of.bytes += lengthOf(event);
				trim(of);
			} else {
				of = { events: [event], bytes: lengthOf(event) };
				held.set(agent, of);
			}
			for (const sink of sinks.get(agent) ?? []) sink(event);
		},
		attach(agent: string, sink: Sink): () => void {
			const ofAgent = sinks.get(agent) ?? new Set<Sink>();
			sinks.set(agent, ofAgent.add(sink));
			for (const event of held.get(agent)?.events ?? []) sink(event);
			return () => ofAgent.delete(sink);
		},
	};
}

/** Must be mounted before the run is asked for: the first bytes can beat the detail. */
export function usePeekStream(runId: string): PeekStream {
	const [store] = useState(createPeekStore);
	useEffect(
		() =>
			window.phingoo?.autoRuns?.onPeek?.((event) => {
				if (event.runId === runId) store.push(event);
			}),
		[runId, store],
	);
	return store;
}
