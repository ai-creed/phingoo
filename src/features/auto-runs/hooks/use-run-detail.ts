import { useEffect, useState } from "react";
import type { AutoRunDetail } from "../../../../shared/contracts/auto-runs";

type Read = {
	runId: string;
	detail: AutoRunDetail | null;
	readAt: number | null;
	failure: { message: string } | null;
};

const unread = (runId: string): Read => ({
	runId,
	detail: null,
	readAt: null,
	failure: null,
});

export function useRunDetail(runId: string): {
	detail: AutoRunDetail | null;
	readAt: number | null;
	failure: { message: string } | null;
	retry(): void;
} {
	const [stored, setStored] = useState(() => unread(runId));
	const read = stored.runId === runId ? stored : unread(runId);
	useEffect(
		() =>
			window.phingoo?.autoRuns?.onRunDetail?.((event) => {
				if (event.runId !== runId) return;
				setStored((previous) => {
					if (event.ok) {
						const { detail, readAt } = event;
						return { runId, detail, readAt, failure: null };
					}
					const kept = previous.runId === runId ? previous : unread(runId);
					return { ...kept, failure: { message: event.message } };
				});
			}),
		[runId],
	);
	return {
		detail: read.detail,
		readAt: read.readAt,
		failure: read.failure,
		retry() {
			setStored({ ...read, failure: null });
			void window.phingoo?.autoRuns?.retryRun?.(runId);
		},
	};
}
