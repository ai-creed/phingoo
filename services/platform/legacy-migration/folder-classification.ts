import { join } from "node:path";
import type { MigrationFs } from "./migration-fs";

// Chromium-created top-level names that hold no user data. Anything not listed
// here counts as user data ("unknown means keep"). Evidence source: Task 12's
// fresh-launch e2e check plus the manual packaged launch in Task 17; Windows
// entries are confirmed in Task 17.
export const DISPOSABLE_ENTRIES: ReadonlySet<string> = new Set([
	"Cache",
	"Code Cache",
	"GPUCache",
	"DawnCache",
	"DawnGraphiteCache",
	"DawnWebGPUCache",
	"GrShaderCache",
	"ShaderCache",
	"Crashpad",
	"Preferences",
	"Network Persistent State",
	"TransportSecurity",
	"Trust Tokens",
	"Shared Dictionary",
	"SharedStorage",
	"Dictionaries",
	"blob_storage",
	"Local State",
	"SingletonLock",
	"SingletonCookie",
	"SingletonSocket",
	".DS_Store",
]);

export function isDisposable(fs: MigrationFs, dir: string): boolean {
	if (!fs.exists(dir)) return true;
	if (!fs.isDirectory(dir)) return false;
	return fs.readdir(dir).every((entry) => DISPOSABLE_ENTRIES.has(entry));
}

export function deleteDisposable(fs: MigrationFs, dir: string): void {
	if (!isDisposable(fs, dir)) {
		throw new Error("not disposable");
	}
	if (!fs.exists(dir)) return;
	for (const entry of fs.readdir(dir)) {
		const path = join(dir, entry);
		if (fs.isDirectory(path)) {
			fs.rmTree(path);
		} else {
			fs.unlinkIfExists(path);
		}
	}
	fs.rmdir(dir);
}
