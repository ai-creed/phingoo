// Apart from the harness: the mock that needs it must not load the service.

/** File reads in progress: virtual time must not pass while one is. */
export const reads: {
	pending: number;
	/** Runs once, between the next read and its answer. */
	meanwhile?: () => void;
} = { pending: 0 };

export function counted<A extends unknown[], R>(
	read: (...args: A) => Promise<R>,
) {
	return async (...args: A) => {
		reads.pending++;
		try {
			const result = await read(...args);
			const { meanwhile } = reads;
			reads.meanwhile = undefined;
			meanwhile?.();
			return result;
		} finally {
			reads.pending--;
		}
	};
}
