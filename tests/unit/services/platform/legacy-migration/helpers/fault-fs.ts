import type { MigrationFs } from "../../../../../../services/platform/legacy-migration/migration-fs";

const MUTATING = [
	"writeFileAtomic",
	"createExclusive",
	"mkdirp",
	"rename",
	"unlinkIfExists",
	"rmdir",
	"rmTree",
] as const;

/**
 * Wraps `base`; after `dieAfter` mutating calls have run, every further call
 * (reads included) throws "simulated crash". `ops` records "<op> <path>".
 */
export function faultFs(
	base: MigrationFs,
	opts: { dieAfter?: number },
): MigrationFs & { ops: string[] } {
	const ops: string[] = [];
	let mutations = 0;
	const dead = (): boolean =>
		opts.dieAfter !== undefined && mutations >= opts.dieAfter;
	const wrapped: Record<string, unknown> = { ops };
	for (const key of Object.keys(base) as (keyof MigrationFs)[]) {
		const fn = base[key] as (...args: string[]) => unknown;
		const mutating = (MUTATING as readonly string[]).includes(key);
		wrapped[key] = (...args: string[]) => {
			if (dead()) throw new Error("simulated crash");
			if (mutating) {
				mutations += 1;
				ops.push(`${key} ${args[0]}`);
			}
			return fn(...args);
		};
	}
	return wrapped as unknown as MigrationFs & { ops: string[] };
}
