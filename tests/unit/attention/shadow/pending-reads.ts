// Apart from the harness: the mock that needs it must not load the service.

/** File reads in progress: virtual time must not pass while one is. */
export const reads = { pending: 0 };

export function counted<A extends unknown[], R>(
	read: (...args: A) => Promise<R>,
) {
	return async (...args: A) => {
		reads.pending++;
		try {
			return await read(...args);
		} finally {
			reads.pending--;
		}
	};
}
