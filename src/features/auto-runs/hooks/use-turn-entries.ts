import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
	createTurnEntries,
	type TurnEntriesStore,
} from "../logic/turn-entries";

export function useTurnEntries(runId: string): TurnEntriesStore {
	const store = useMemo(
		() =>
			createTurnEntries((turnId, before) =>
				window.phingoo?.autoRuns?.readTurn?.({ runId, turnId, before }),
			),
		[runId],
	);
	useSyncExternalStore(store.subscribe, store.version);
	useEffect(() => {
		store.attach();
		return store.detach;
	}, [store]);
	return store;
}
