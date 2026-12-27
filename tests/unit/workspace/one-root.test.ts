import { screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
	NAMES,
	startWithThree,
	type Name,
	type Three,
} from "../helpers/three-repositories";

let three: Three;
afterEach(() => three.clean());

describe("a move is held by unsaved text, as git does not list its worktree", () => {
	/** `a` is renamed and added again, with text in the worktree inside. */
	const hold = async (rootOfA: "link" | "folder") => {
		three = await startWithThree(rootOfA);
		await three.select(1);
		await three.edit("typed");
		three.rename("a");
		await three.app.add(three.folders.a);
		three.check();
		expect(three.app.banner()).toContain("has unsaved text");
		expect(three.root("a")).toBe(three.folders.a);
	};

	it.each<[string, () => Promise<void>]>([
		["a quit", () => three.quitAndStart()],
		["a reload of the window", () => three.reload()],
		[
			"a discard and a quit before the next refresh",
			async () => {
				await three.app.header(three.ids.c);
				await three.answer("Discard");
				await three.app.header(three.ids.a);
				await three.quitAndStart();
			},
		],
	])("the next start has all workspaces after %s", async (_, act) => {
		await hold("folder");

		await act();

		expect(three.app.startupError()).toBeNull();
		expect(three.active()).toBe("a");
		expect(three.root("a")).toBe(three.folders.a);
		three.check();
	});

	it.each(["link", "folder"] as const)(
		"it is over once the folder has its former name again (opened at its %s)",
		async (rootOfA) => {
			await hold(rootOfA);
			three.rename("a");
			three.app.failures.length = 0;

			await three.app.refresh();

			expect(three.app.failures).toEqual([]);
			expect(three.app.banner()).toBeNull();
			expect(three.at(three.root("a"))).toBe("a");
			three.check();
			await three.save();
			expect(three.hasUnsaved()).toBe(false);
			expect(screen.getByRole("status").textContent).toContain("Saved");
			three.check();
		},
	);

	const discard = async () => {
		await three.app.header(three.ids.c);
		await three.answer("Discard");
		await three.app.header(three.ids.a);
	};
	const repairedAndBack = () => {
		three.repair("a");
		three.rename("a");
	};
	const deletedAndBack = () => {
		three.deleteInside("a");
		three.rename("a");
	};
	const toThirdPlace = () => three.rename("a", "a3");
	const repairedAndToThirdPlace = () => {
		three.repair("a");
		toThirdPlace();
	};

	it.each<[string, () => void, boolean]>([
		["was repaired and has its former name again", repairedAndBack, true],
		["lost the worktree", () => three.deleteInside("a"), false],
		["lost it and has its former name again", deletedAndBack, false],
		["is at a third place", toThirdPlace, true],
		["was repaired and is at a third place", repairedAndToThirdPlace, true],
	])(
		"it goes on when the folder %s, until the operator does as told",
		async (_, change, isThere) => {
			await hold("folder");
			change();

			for (const act of [
				() => three.app.refresh(),
				() => three.app.add(three.folders.a),
				// It fails, as git does not list the worktree.
				() => three.save(),
				() => three.app.refresh(),
			]) {
				await act();
				// The text is still there.
				three.check();
				expect(three.isHeld("a")).toBe(true);
			}
			expect(three.root("a")).toBe(three.folders.a);
			expect(three.app.banner()).toContain(
				`git worktree repair "${three.folders.a}/trees/i" in "${three.folders.a}"`,
			);

			three.app.failures.length = 0;
			if (isThere) {
				await three.doAsTold();
				expect(three.hasUnsaved()).toBe(true);
				three.check();
				await three.save();
			} else {
				await discard();
				await three.app.refresh();
			}
			expect(three.hasUnsaved()).toBe(false);
			expect(three.app.failures).toEqual([]);
			expect(three.app.banner()).toBeNull();
		},
	);

	// Without a hold a refresh ends an open session that git does not list, if the
	// main folder is where the session has it.
	it.each<[string, "stays" | "ends", () => void]>([
		["has its former name again", "stays", () => three.rename("a")],
		["was repaired and has its former name again", "ends", repairedAndBack],
		["lost the worktree", "stays", () => three.deleteInside("a")],
		["lost it and has its former name again", "ends", deletedAndBack],
		["is at a third place", "stays", toThirdPlace],
		["was repaired and is at a third place", "stays", repairedAndToThirdPlace],
	])(
		"once the text is discarded nothing is held when the folder %s, and the session %s",
		async (_, session, change) => {
			await hold("folder");
			await discard();
			change();
			three.app.failures.length = 0;

			await three.app.add(three.folders.a);
			await three.app.refresh();

			expect(three.app.failures).toEqual([]);
			expect(three.app.banner()).toBeNull();
			expect(three.root("a")).toBe(three.folders.a);
			if (session === "stays") three.check();
			expect(!!three.noteOf("a inside")).toBe(session === "stays");
			expect(three.noteOf("a main")).toBeDefined();
			expect(three.noteOf("a outside")).toBeDefined();
			expect(three.app.hidden()).toEqual([]);
		},
	);
});

/** Numbers from 0 to 1, always the same ones for a seed. */
function numbersOf(seed: number) {
	let state = seed;
	return () => {
		state = (state + 0x6d2b79f5) | 0;
		let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
		mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
		return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
	};
}

/** Within a step in which a call fails: then only `check` holds. */
let isDisturbed = false;

/**
 * A step fails if no known folder opens its workspace, and only then. A move that
 * is held says so.
 */
const expectFailure = (isExpected: boolean) => {
	const failures = three.app.failures
		.splice(0)
		.filter(
			(message) =>
				!(three.hasUnsaved() && message.includes("has unsaved text")),
		);
	if (isDisturbed) return;
	expect(failures, "failures").toHaveLength(isExpected ? 1 : 0);
};
/** If a known folder opens a workspace, its root does. */
const expectRootOpens = (name: Name) => {
	if (!isDisturbed && three.isKnown(name)) {
		expect(three.at(three.root(name)), `what the root of ${name} opens`).toBe(
			name,
		);
	}
};
/**
 * An older defect: a refresh or an add ends an open session whose worktree git
 * does not list for the moment. So git is told of the folder before, unless
 * unsaved text holds the sessions.
 */
const listAll = (name: Name) => {
	if (three.isHeld(name) || !three.isKnown(name)) return;
	if (three.hasUnlisted(name)) three.repair(name);
};
/**
 * Another one: a worktree that has moved by itself is only followed by an add of
 * its own folder. If the root is gone with it and another folder is added, the
 * session ends.
 */
const wouldLeaveOutside = (path: string, name: Name) =>
	path !== three.outside[name] &&
	three.isLeftOutside(name) &&
	three.at(three.root(name)) !== name;
const add = async (path: string, name: Name) => {
	if (wouldLeaveOutside(path, name)) return;
	listAll(name);
	const isThere = three.at(path) === name;
	await three.app.add(path);
	expectFailure(!isThere);
	if (isThere) expectRootOpens(name);
};
const load = async (name: Name, by: "header" | "hydrate") => {
	const isExpected = !three.isLoaded(name) && !three.isKnown(name);
	const isLoading = !three.isLoaded(name) && !isExpected;
	await three.app[by](three.ids[name]);
	// The background leaves the message to the header.
	expectFailure(isExpected && by === "header");
	if (isLoading) expectRootOpens(name);
};
/**
 * An older defect: a start that finds the workspace of the screen at none of its
 * known folders drops the others, and lets a repository take over the sessions
 * of another one if the link leads to it.
 */
const wouldStartWithoutActive = () => !three.isKnown(three.active());
/**
 * A limit: the state file has only the root. So a session of a worktree outside
 * that has not followed to it waits at the former place after a start.
 */
const wouldForgetOutside = () =>
	NAMES.some((name) => three.isLinked(name) && three.isBehind(name));
const start = async (begin: () => Promise<void>) => {
	if (wouldStartWithoutActive() || wouldForgetOutside()) return;
	const was = three.active();
	await begin();
	expect(three.app.startupError()).toBeNull();
	expect(three.active()).toBe(was);
	expectFailure(false);
	expectRootOpens(was);
};

const steps: Record<
	string,
	(name: Name, number: number) => Promise<void> | void
> = {
	"rename the folder": (name, number) =>
		three.rename(name, number < 250 ? `${name}3` : undefined),
	// Only if it is the root: in any other case its session ends, see above.
	"rename the folder outside": (name) => {
		if (three.isLinked(name)) three.renameOutside(name);
	},
	"repair the worktrees": (name) => void three.repair(name),
	"lead the link to": (name) => three.leadLinkTo(name),
	"add the folder": (name) => add(three.folders[name], name),
	"add the folder outside": (name) => add(three.outside[name], name),
	"add the link": async () => {
		const name = three.at(three.link);
		if (name) await add(three.link, name);
	},
	"open by the header": (name) => load(name, "header"),
	"load in the background": (name) => load(name, "hydrate"),
	refresh: async () => {
		const name = three.active();
		const isExpected = !three.isKnown(name);
		listAll(name);
		await three.app.refresh();
		expectFailure(isExpected);
		expectRootOpens(name);
	},
	"a call fails": async (name, number) => {
		const step = asking[Math.floor(number / 2) % asking.length];
		three.failOnce(number % 2 ? "openRepository" : "listWorktrees");
		isDisturbed = true;
		try {
			await steps[step](name, number);
		} finally {
			isDisturbed = false;
			three.failOnce(null);
		}
	},
	"make a worktree": async (name) => {
		const { wanted, made } = await three.makeWorktree(name);
		expect(made, `repositories with a new worktree of ${name}`).toEqual(wanted);
	},
	"select a worktree": (_, number) => three.select(number),
	"type a note": (_, number) => three.type(`typed ${number}`),
	"type unsaved text": async (_, number) => {
		if (!three.hasUnsaved()) await three.select(1 + (number % 2));
		await three.edit(`unsaved ${number}`);
	},
	save: () => three.save(),
	"quit and start": () => start(three.quitAndStart),
	"reload the window": () => start(three.reload),
};

/** Those that ask the main process to open or to list. */
const asking = [
	"add the folder",
	"add the folder outside",
	"add the link",
	"open by the header",
	"load in the background",
	"refresh",
];

/** Together they lead to a move that is held, and to what can follow on it. */
const often = [
	"type unsaved text",
	"rename the folder",
	"rename the folder outside",
	"add the folder",
	"add the folder outside",
	"repair the worktrees",
	"refresh",
];

/**
 * Each of these has failed on some earlier state of the code. For many others:
 * ONE_ROOT_ORDERS=1000, from ONE_ROOT_FIRST on.
 */
const { ONE_ROOT_ORDERS: length, ONE_ROOT_FIRST: first = 1 } = process.env;
const orders = length
	? Array.from({ length: Number(length) }, (_, index) => Number(first) + index)
	: [2, 19, 24, 53, 65, 79, 93, 465];

it.each(orders)(
	"the roots agree and nothing changes its repository in the random order %i",
	async (seed) => {
		const number = numbersOf(seed);
		const pick = <T>(of: readonly T[]) => of[Math.floor(number() * of.length)];
		const done: string[] = [];
		const go = async (step: string, name: Name) => {
			done.push(`${step} (${name})`);
			await steps[step](name, Math.floor(number() * 1000));
			const answer = pick(["Discard", "Cancel"] as const);
			await three.answer(answer);
			three.check();
		};
		three = await startWithThree(pick(["link", "folder"]));
		try {
			three.check();
			for (let count = 0; count < 14; count++) {
				await go(
					pick([...Object.keys(steps), ...often, ...often]),
					pick([...NAMES, three.active(), three.active(), three.active()]),
				);
			}
			for (const name of NAMES) {
				done.push(`at last: ${name}`);
				await load(name, "header");
				await three.answer("Discard");
				if (three.active() !== name) continue;
				await go("refresh", name);
			}
		} catch (error) {
			throw new Error(`${seed}: ${done.join(", ")}\n${error}`, {
				cause: error,
			});
		}
	},
	20_000,
);
