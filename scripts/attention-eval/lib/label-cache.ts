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

const isCount = (value: unknown) => Number.isFinite(value);

function isLabelEntry(
	entry: Record<string, unknown> | null,
): entry is CachedLabel {
	return (
		entry !== null &&
		isCount(entry.rubricVersion) &&
		isCount(entry.tokens) &&
		typeof entry.excerptHash === "string" &&
		typeof entry.labellerVersion === "string" &&
		typeof entry.caseId === "string" &&
		["waiting", "ready", "uncertain"].includes(entry.label as string)
	);
}

/**
 * The labels made under the current rubric. Where two labeller versions have
 * labelled one excerpt, the one that sorts last is used. `tokens` is what every
 * label in the folder cost, whichever rubric or side it was made for.
 */
export function readCache(dir: string): {
	find(excerpt: string): CachedLabel | undefined;
	tokens: number;
	damaged: number;
} {
	const entries = new Map<string, CachedLabel>();
	let tokens = 0;
	let damaged = 0;
	for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
		if (!LABEL_FILE.test(name)) continue;
		const entry = readJson(join(dir, name));
		if (!isLabelEntry(entry)) {
			damaged++;
			continue;
		}
		tokens += entry.tokens;
		if (entry.rubricVersion !== RUBRIC_VERSION) continue;
		const held = entries.get(entry.excerptHash);
		if (
			!held ||
			entry.labellerVersion.localeCompare(held.labellerVersion) > 0
		) {
			entries.set(entry.excerptHash, entry);
		}
	}
	return { find: (excerpt) => entries.get(sha(excerpt)), tokens, damaged };
}

export function readFailures(dir: string): {
	failures: Failures;
	damaged: number;
} {
	const file = join(dir, FAILURES_FILE);
	if (!existsSync(file)) return { failures: {}, damaged: 0 };
	const stored = readJson(file);
	if (!stored) return { failures: {}, damaged: 1 };
	const failures: Failures = {};
	let damaged = 0;
	for (const [caseId, raw] of Object.entries(stored)) {
		const one = asObject(raw);
		if (typeof one?.reason === "string" && isCount(one.tokens)) {
			failures[caseId] = one as Failures[string];
		} else {
			damaged++;
		}
	}
	return { failures, damaged };
}

export function writeFailures(dir: string, failures: Failures): void {
	writeJson(dir, FAILURES_FILE, failures);
}
