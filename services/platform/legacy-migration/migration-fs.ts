import { randomBytes } from "node:crypto";
import {
	linkSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";

export interface MigrationFs {
	/** Follows symlinks. */
	exists(p: string): boolean;
	/** Follows symlinks. */
	isDirectory(p: string): boolean;
	/** lstat-based: true only when `p` itself is a symlink; false when missing. */
	isSymlink(p: string): boolean;
	readdir(p: string): string[];
	readFile(p: string): string;
	/** Writes a temp file, then renames it into place. */
	writeFileAtomic(p: string, data: string): void;
	/** Throws an error with code EEXIST when the file already exists. */
	createExclusive(p: string, data: string): void;
	mkdirp(p: string): void;
	rename(from: string, to: string): void;
	/** ENOENT is ignored. */
	unlinkIfExists(p: string): void;
	/** Non-recursive; throws if not empty. */
	rmdir(p: string): void;
	/** Recursive; only called on allowlisted entries. */
	rmTree(p: string): void;
	mtimeMs(p: string): number;
}

export const nodeMigrationFs: MigrationFs = {
	exists(p) {
		try {
			statSync(p);
			return true;
		} catch {
			return false;
		}
	},
	isDirectory(p) {
		try {
			return statSync(p).isDirectory();
		} catch {
			return false;
		}
	},
	isSymlink(p) {
		try {
			return lstatSync(p).isSymbolicLink();
		} catch {
			return false;
		}
	},
	readdir: (p) => readdirSync(p),
	readFile: (p) => readFileSync(p, "utf8"),
	writeFileAtomic(p, data) {
		const tmp = `${p}.tmp`;
		writeFileSync(tmp, data);
		renameSync(tmp, p);
	},
	createExclusive(p, data) {
		// Hard-link a fully written temp file so a reader never sees an empty `p`.
		const tmp = `${p}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
		try {
			writeFileSync(tmp, data);
			linkSync(tmp, p);
		} finally {
			try {
				unlinkSync(tmp);
			} catch {
				// tmp already gone
			}
		}
	},
	mkdirp(p) {
		mkdirSync(p, { recursive: true });
	},
	rename: (from, to) => renameSync(from, to),
	unlinkIfExists(p) {
		try {
			unlinkSync(p);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
				throw error;
			}
		}
	},
	rmdir: (p) => rmdirSync(p),
	rmTree: (p) => rmSync(p, { recursive: true, force: true }),
	mtimeMs: (p) => statSync(p).mtimeMs,
};
