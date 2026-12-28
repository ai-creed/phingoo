// Which conversations are for tuning the rules and which stay untouched to
// score them, drawn once and kept in a local file.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type Split = {
	seed: number;
	createdAt: string;
	tuning: string[];
	evaluation: string[];
};

/** Mulberry32: small, and the same numbers for the same seed everywhere. */
function random(seed: number): () => number {
	let state = seed >>> 0;
	return () => {
		state = (state + 0x6d2b79f5) >>> 0;
		let t = state;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
	};
}

export function shuffled<T>(items: readonly T[], seed: number): T[] {
	const next = random(seed);
	const out = [...items];
	for (let i = out.length - 1; i > 0; i--) {
		const j = Math.floor(next() * (i + 1));
		[out[i], out[j]] = [out[j], out[i]];
	}
	return out;
}

const exists = (file: string) => new Error(`${file} already exists`);

/** The keys that must share a side, as one list each. */
function unitsOf(
	keys: readonly string[],
	together: readonly (readonly string[])[],
): string[][] {
	const units = new Map(keys.map((key) => [key, [key]]));
	for (const group of together) {
		const [first, ...rest] = group.flatMap((key) => units.get(key) ?? []);
		if (first === undefined) continue;
		const unit = units.get(first) as string[];
		for (const key of rest) {
			const other = units.get(key) as string[];
			if (other === unit) continue;
			unit.push(...other);
			for (const moved of other) units.set(moved, unit);
		}
	}
	return [...new Set(units.values())];
}

/**
 * A key of the form `provider:id` is drawn among its provider's keys, so each
 * provider gets about the same share on each side.
 */
export function createSplit(o: {
	file: string;
	seed: number;
	conversations: string[];
	evaluationShare: number;
	together?: readonly (readonly string[])[];
}): Split {
	const groups = new Map<string, string[]>();
	// Sorted, so membership depends on the set and the seed alone.
	for (const key of [...o.conversations].sort()) {
		const group = key.slice(0, Math.max(0, key.indexOf(":")));
		const of = groups.get(group);
		if (of) of.push(key);
		else groups.set(group, [key]);
	}
	const tuning: string[] = [];
	const evaluation: string[] = [];
	for (const keys of groups.values()) {
		const held = Math.round(keys.length * o.evaluationShare);
		const drawn: string[] = [];
		const rest: string[] = [];
		// The last unit drawn may carry the side a little past its share.
		for (const unit of shuffled(unitsOf(keys, o.together ?? []), o.seed)) {
			(drawn.length < held ? drawn : rest).push(...unit);
		}
		evaluation.push(...drawn.sort());
		tuning.push(...rest.sort());
	}
	const split: Split = {
		seed: o.seed,
		createdAt: new Date().toISOString(),
		tuning,
		evaluation,
	};
	mkdirSync(dirname(o.file), { recursive: true });
	try {
		writeFileSync(o.file, `${JSON.stringify(split, null, "\t")}\n`, {
			flag: "wx",
		});
	} catch (error) {
		throw (error as NodeJS.ErrnoException).code === "EEXIST"
			? exists(o.file)
			: error;
	}
	return split;
}

export function readSplit(file: string): Split {
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		throw new Error(`no split file at ${file}: run history split first`);
	}
	let split: Partial<Split> | null = null;
	try {
		split = JSON.parse(text) as Partial<Split> | null;
	} catch {
		// Reported as damaged below.
	}
	if (
		typeof split?.seed !== "number" ||
		!Number.isFinite(Date.parse(split.createdAt ?? "")) ||
		!Array.isArray(split.tuning) ||
		!Array.isArray(split.evaluation)
	) {
		throw new Error(`damaged split file: ${file}`);
	}
	return split as Split;
}
