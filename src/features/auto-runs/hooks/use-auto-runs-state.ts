import { useEffect, useState } from "react";
import type { AutoRunsState } from "../../../../shared/contracts/auto-runs";

export function useAutoRunsState(): AutoRunsState {
	const [state, setState] = useState<AutoRunsState>({ kind: "loading" });
	useEffect(() => {
		const api = window.phingoo?.autoRuns;
		if (!api) return;
		// The answer to getState can land after a newer push.
		let superseded = false;
		const unsubscribe = api.onState((next) => {
			superseded = true;
			setState(next);
		});
		void api.getState().then((first) => {
			if (!superseded) setState(first);
		});
		return () => {
			superseded = true;
			unsubscribe();
		};
	}, []);
	return state;
}
