import type { GitDiff } from "../../../shared/models/git-diff";

export type ReviewLoadState<T> = {
	data: T | null;
	stale: boolean;
	message: string | null;
};

export type DiffLoadState = ReviewLoadState<GitDiff> & {
	/** When the read that settled this state was issued; a failed read sets it too. */
	requestedAt?: number;
};
