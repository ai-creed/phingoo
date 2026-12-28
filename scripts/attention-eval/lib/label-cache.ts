// Model labels on disk, one file for each, so that a report can be rebuilt
// without the CLI. No excerpt is ever written here.
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { asObject } from "../../../services/attention/transcript/types.js";
import { type Label, RUBRIC_VERSION } from "./labeller.js";

export type CachedLabel = {
	excerptHash: string;
	rubricVersion: number;
	labellerVersion: string;
	label: Label;
	tokens: number;
	caseId: string;
};

/** The replies that were tried and got no label, by case ID. */
export type Failures = Record<string, { reason: string; tokens: number }>;

const LABEL_FILE = /^[0-9a-f]{64}\.json$/;
const FAILURES_FILE = "failures.json";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

export function cacheKey(o: {
	excerpt: string;
	rubricVersion: number;
	labellerVersion: string;
}): string {
	return sha(
		JSON.stringify([o.rubricVersion, o.labellerVersion, sha(o.excerpt)]),
	);
}

/** Renamed into place, so a reader never sees half a file. */
function writeJson(dir: string, name: string, value: unknown): void {
	mkdirSync(dir, { recursive: true });
	const temporary = join(dir, `.${name}.${process.pid}`);
	writeFileSync(temporary, `${JSON.stringify(value, null, "\t")}\n`);
	renameSync(temporary, join(dir, name));
}

function readJson(file: string): Record<string, unknown> | null {
	try {
		return asObject(JSON.parse(readFileSync(file, "utf8")));
	} catch {
		return null;
	}
}

export function writeLabel(
	dir: string,
	excerpt: string,
	o: Pick<CachedLabel, "label" | "tokens" | "labellerVersion" | "caseId">,
): void {
	const entry: CachedLabel = {
		excerptHash: sha(excerpt),
		rubricVersion: RUBRIC_VERSION,
		labellerVersion: o.labellerVersion,
		label: o.label,
		tokens: o.tokens,
		caseId: o.caseId,
	};
	writeJson(dir, `${cacheKey({ excerpt, ...entry })}.json`, entry);
}

/**
 * The labels made under the current rubric. Where two labeller versions have
 * labelled one excerpt, the one that sorts last is used.
 */
export function readCache(dir: string): {
	find(excerpt: string): CachedLabel | undefined;
} {
	const entries = new Map<string, CachedLabel>();
	for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
		if (!LABEL_FILE.test(name)) continue;
		const entry = readJson(join(dir, name)) as CachedLabel | null;
		if (
			entry?.rubricVersion !== RUBRIC_VERSION ||
			typeof entry.excerptHash !== "string" ||
			!["waiting", "ready", "uncertain"].includes(entry.label)
		) {
			continue;
		}
		const held = entries.get(entry.excerptHash);
		if (
			!held ||
			entry.labellerVersion.localeCompare(held.labellerVersion) > 0
		) {
			entries.set(entry.excerptHash, entry);
		}
	}
	return { find: (excerpt) => entries.get(sha(excerpt)) };
}

export function readFailures(dir: string): Failures {
	return (readJson(join(dir, FAILURES_FILE)) ?? {}) as Failures;
}

export function writeFailures(dir: string, failures: Failures): void {
	writeJson(dir, FAILURES_FILE, failures);
}
