export const LEGACY_STORAGE_PREFIX = "ai14all.";
export const STORAGE_PREFIX = "phingoo.";
export const LEGACY_STORAGE_MIGRATED_KEY = "phingoo.legacyStorageMigrated";

/**
 * Copies every `ai14all.*` localStorage key to its `phingoo.*` name once.
 * Old keys are left in place and an existing new key is never overwritten.
 */
export function migrateLegacyStorage(storage?: Storage): void {
	try {
		const target = storage ?? localStorage;
		if (target.getItem(LEGACY_STORAGE_MIGRATED_KEY) !== null) return;

		// Collect first: writing while iterating key(i) would shift indices.
		const legacyKeys: string[] = [];
		for (let i = 0; i < target.length; i += 1) {
			const key = target.key(i);
			if (key !== null && key.startsWith(LEGACY_STORAGE_PREFIX))
				legacyKeys.push(key);
		}

		for (const legacyKey of legacyKeys) {
			const newKey =
				STORAGE_PREFIX + legacyKey.slice(LEGACY_STORAGE_PREFIX.length);
			if (target.getItem(newKey) === null) {
				const value = target.getItem(legacyKey);
				if (value !== null) target.setItem(newKey, value);
			}
		}

		target.setItem(LEGACY_STORAGE_MIGRATED_KEY, "1");
	} catch {
		// A storage failure must not block app launch; the next launch retries.
	}
}
