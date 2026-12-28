import {
	existsSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cleanup, screen } from "@testing-library/react";
import { expect } from "vitest";
import type { PersistedSavedWorkspace } from "../../../shared/models/persisted-workspace-state";
import { buildSavedWorkspace } from "../../../src/features/workspace/logic/workspace-persistence";
import { renderApp } from "./app-hooks";
import { backend } from "./fake-desktop";
import {
	isAsked,
	press,
	readme,
	save,
	typeText,
	useOpenFile,
} from "./open-editor";
import { git, makeRepository, useRealGit } from "./real-git";
import { savedWithTerminals } from "./saved-workspace";

export const NAMES = ["a", "b", "c"] as const;
export type Name = (typeof NAMES)[number];
const PLACES = ["main", "inside", "outside"] as const;
type Place = `${Name} ${(typeof PLACES)[number]}`;
const placesOf = (name: Name) =>
	PLACES.map((place): Place => `${name} ${place}`);

/**
 * The app with three workspaces that were saved, on top of real git: each has a
 * worktree inside the main folder and one outside of it. `a` was opened at
 * `rootOfA`, and is on the screen, `c` at its worktree outside. A folder is
 * renamed from `a` to `a2` and back, the one outside from `out-a` to `out-a2`.
 *
 * `check` holds the app to one rule. The window, the main process and the state
 * file name the same root for a workspace. No session, note, review comment,
 * terminal or unsaved text goes to another repository, and none is lost.
 */
export async function startWithThree(rootOfA: "link" | "folder") {
	backend.reset();
	const real = useRealGit();
	const at = (...path: string[]) => join(real.dir, ...path);
	const link = at("link");
	const folders: Record<Name, string> = { a: at("a"), b: at("b"), c: at("c") };
	const outside = { ...folders };
	const ids = {} as Record<Name, string>;
	const first = {} as Record<Name, PersistedSavedWorkspace>;
	symlinkSync(folders.a, link);

	/** The worktree that a path is, or was before its repository was renamed. */
	const placeOf = (path: string): Place => {
		const [folder, inside] = path.slice(real.dir.length + 1).split("/");
		const [, name] = folder.match(/^out-(.)/) ?? [];
		if (name) return `${name as Name} outside`;
		return `${folder[0] as Name} ${inside ? "inside" : "main"}`;
	};

	// What each worktree has to have.
	const notes: Partial<Record<Place, string>> = {};
	const texts: Partial<Record<Place, string>> = {};
	const comments: Partial<Record<Place, string>> = {};
	let commentsMoved = 0;
	/** The worktree that each terminal was started in. */
	const terminals: Record<string, Place> = {};
	/** The terminals that each has had since the app started. */
	let panes: Partial<Record<Place, string[]>> = {};
	let unsaved: { place: Place; text: string } | null = null;

	for (const name of NAMES) {
		outside[name] = at(`out-${name}`);
		const paths = [
			folders[name],
			join(folders[name], "trees", "i"),
			outside[name],
		];
		makeRepository(paths[0], ...paths.slice(1));
		ids[name] = await real.workspaceAt(folders[name]);
		const root = {
			a: rootOfA === "link" ? link : folders.a,
			b: folders.b,
			c: outside.c,
		}[name];
		const saved = savedWithTerminals(ids[name], root, paths, paths[0]);
		saved.repoId = saved.snapshot.repoId = ids[name].replace("workspace:", "");
		first[name] = saved;
		for (const path of paths) {
			const place = placeOf(path);
			notes[place] = `saved ${path}`;
			texts[place] = `text of ${place}`;
			comments[place] = path;
			backend.files[readme(path)] = { content: texts[place], mtimeMs: 1 };
		}
	}

	const render = () => renderApp([], { useAlso: useOpenFile });
	let app = render();
	await app.restore(first.a, [first.b, first.c]);

	const entry = (name: Name) => app.entry(ids[name]);
	const active = () => NAMES.find((name) => ids[name] === app.active())!;
	const shown = () => app.state(ids[active()])!.selectedWorktreeId!;
	/** As App writes it. */
	const saved = (name: Name): PersistedSavedWorkspace => {
		const { workspaceState, repository, persistedSnapshot } = entry(name);
		return workspaceState
			? buildSavedWorkspace(
					ids[name],
					repository.rootPath,
					repository.repoId,
					workspaceState,
				)
			: persistedSnapshot!;
	};
	const sessionsOf = (name: Name) => saved(name).snapshot.worktreeSessions;
	/** A linked worktree leads nowhere until git is told of a new main folder. */
	const leadsTo = (name: Name, path: string) => {
		if (!existsSync(path)) return false;
		try {
			const [gitDir] = git(path, "rev-parse", "--git-common-dir").split("\n");
			return (
				realpathSync(resolve(path, gitDir)) === join(folders[name], ".git")
			);
		} catch {
			return false;
		}
	};
	const openedAt = (name: Name) => {
		const { repository, sessionsRoot } = entry(name);
		return sessionsRoot ?? repository.realPath ?? repository.rootPath;
	};
	/** Whether a workspace was opened at its worktree outside the main folder. */
	const isLinked = (name: Name) => placeOf(openedAt(name)).endsWith("outside");
	/** Whether one of its known folders still opens a workspace. */
	const isKnown = (name: Name) => {
		const second = isLinked(name)
			? openedAt(name)
			: sessionsOf(name)[0].worktreeId;
		return [entry(name).repository.rootPath, second].some((path) =>
			leadsTo(name, path),
		);
	};

	/** Git goes on naming a worktree whose folder is gone. */
	const isListed = (name: Name, path: string) =>
		existsSync(path) &&
		git(folders[name], "worktree", "list", "--porcelain")
			.split("\n")
			.includes(`worktree ${path}`);
	/**
	 * Whether the worktree of an open session is where it was, and git does not
	 * list it there: it was told of another place in between.
	 */
	const hasUnlisted = (name: Name) =>
		Object.keys(entry(name).workspaceState?.sessionsByWorktreeId ?? {}).some(
			(id) => existsSync(id) && !isListed(name, id),
		);
	/** Where the worktree of a place is by now. */
	const pathOf = (place: Place) => {
		const name = place[0] as Name;
		if (place.endsWith("outside")) return outside[name];
		return place.endsWith("inside")
			? join(folders[name], "trees", "i")
			: folders[name];
	};

	const nextName = (was: string, name: string) =>
		was === at(name) ? `${name}2` : name;
	const move = (was: string, to: string) => {
		const is = at(to);
		renameSync(was, is);
		for (const [path, file] of Object.entries(backend.files)) {
			if (!path.startsWith(`${was}/`)) continue;
			delete backend.files[path];
			backend.files[is + path.slice(was.length)] = file;
		}
		return is;
	};

	const startAgain = async () => {
		const names = [active(), ...NAMES.filter((name) => name !== active())];
		const [onScreen, ...others] = names.map(saved);
		app.unmount();
		backend.unsaved.clear();
		unsaved = null;
		app = render();
		await app.restore(onScreen, others);
	};

	const checkSessions = (name: Name) => {
		// Git can list a worktree that there is no session for yet.
		const sessions = sessionsOf(name).filter(({ note }) => note !== "");
		const byPlace = <T>(of: (session: (typeof sessions)[number]) => T) =>
			sessions
				.map((session) => [placeOf(session.worktreeId), of(session)])
				.sort();
		const wanted = <T>(of: Partial<Record<Place, T>>) =>
			placesOf(name)
				.map((place) => [place, of[place]])
				.sort();
		expect(
			byPlace(({ note }) => note),
			"notes",
		).toEqual(wanted(notes));
		expect(wanted(comments), "review comments").toEqual(
			byPlace(({ worktreeId }) => worktreeId),
		);

		const { workspaceState, worktrees } = entry(name);
		for (const { worktreeId, processSessions } of sessions) {
			const place = placeOf(worktreeId);
			const running = processSessions
				.map(({ terminalSessionId }) => terminalSessionId ?? "")
				.filter((id) => backend.running.has(id));
			expect(
				running.map((id) => terminals[id]),
				`terminals in ${place}`,
			).toEqual(running.map(() => place));
			// Only those of a session end that waits, in a loaded workspace, for git
			// to list its worktree.
			const isWaiting =
				workspaceState &&
				!workspaceState.sessionsByWorktreeId[worktreeId] &&
				!worktrees.some(({ id }) => id === worktreeId);
			if (!isWaiting) {
				expect(running, `terminals of ${place}`).toEqual(
					expect.arrayContaining(panes[place] ?? []),
				);
			}
			panes[place] = running;
		}
	};

	const check = () => {
		for (const moved of backend.rebased.slice(commentsMoved)) {
			for (const place of NAMES.flatMap(placesOf)) {
				comments[place] = moved[comments[place]!] ?? comments[place];
			}
		}
		commentsMoved = backend.rebased.length;
		for (const [id, { worktreeId }] of backend.running) {
			terminals[id] ??= placeOf(worktreeId);
		}

		expect(
			NAMES.filter((name) => entry(name)),
			"workspaces",
		).toEqual([...NAMES]);
		for (const name of NAMES) {
			const root = entry(name).repository.rootPath;
			// The main process knows no workspace that was not opened since it
			// started. A link of another one can have it open one whose linked
			// worktree is away: then it cannot go back to there.
			const isAway = isLinked(name) && !isKnown(name);
			const inMain = real.registry
				.listEntries()
				.find(({ workspaceId }) => workspaceId === ids[name] && !isAway);
			expect(
				{
					stateFile: saved(name).repositoryPath,
					snapshot: saved(name).snapshot.repositoryPath,
					main: inMain?.repository.rootPath ?? root,
				},
				`roots of ${name}`,
			).toEqual({ stateFile: root, snapshot: root, main: root });
			checkSessions(name);
		}
		const inPanes = NAMES.flatMap(sessionsOf).flatMap((session) =>
			session.processSessions.map((process) => process.terminalSessionId),
		);
		expect(
			[...backend.running.keys()].filter((id) => !inPanes.includes(id)),
			"terminals without a pane",
		).toEqual([]);

		for (const name of NAMES) {
			for (const place of placesOf(name)) {
				const path = Object.keys(backend.files).find(
					(file) => placeOf(file.replace("/README.md", "")) === place,
				)!;
				expect(backend.files[path].content, `file of ${place}`).toBe(
					texts[place],
				);
			}
		}
		if (unsaved) {
			expect(
				{
					place: placeOf(shown()),
					text: screen.queryByTestId<HTMLTextAreaElement>("monaco")?.value,
					files: [...backend.unsaved],
				},
				"unsaved text",
			).toEqual({ ...unsaved, files: [readme(shown())] });
		}
	};

	return {
		get app() {
			return app;
		},
		ids,
		folders,
		outside,
		link,
		active,
		check,
		isLinked,
		isKnown,
		hasUnlisted,
		/** Whether the root of a workspace has gone ahead of its sessions. */
		isBehind: (name: Name) => !!entry(name).sessionsRoot,
		/** Whether its session outside is still where the worktree was before. */
		isLeftOutside: (name: Name) =>
			!sessionsOf(name).some(
				({ worktreeId, note }) => note !== "" && worktreeId === outside[name],
			),
		root: (name: Name) => entry(name).repository.rootPath,
		isLoaded: (name: Name) => !!entry(name).workspaceState,
		/** Which repository a path leads to by now. */
		at: (path: string) => NAMES.find((name) => leadsTo(name, path)),
		hasUnsaved: () => unsaved !== null,

		/**
		 * Whether unsaved text keeps the sessions of a workspace where they are: it
		 * does until git lists the worktree of the text.
		 */
		isHeld: (name: Name) =>
			!!entry(name).sessionsRoot &&
			!!unsaved?.place.startsWith(name) &&
			!isListed(name, pathOf(unsaved.place)),
		noteOf: (place: Place) =>
			sessionsOf(place[0] as Name).find(
				({ worktreeId, note }) => note !== "" && placeOf(worktreeId) === place,
			)?.note,

		rename: (name: Name, to = nextName(folders[name], name)) => {
			folders[name] = move(folders[name], to);
		},
		renameOutside: (name: Name) => {
			outside[name] = move(
				outside[name],
				nextName(outside[name], `out-${name}`),
			);
		},
		/** Git lists both linked worktrees where they are now. */
		repair: (name: Name) =>
			git(
				folders[name],
				"worktree",
				"repair",
				pathOf(`${name} inside`),
				outside[name],
			),
		/**
		 * Has the main process make a worktree for a workspace that it has opened.
		 * Tells which repository should get it, and which ones did. It is removed
		 * again.
		 */
		makeWorktree: async (name: Name) => {
			const opened = real.registry
				.listEntries()
				.find(({ workspaceId }) => workspaceId === ids[name]);
			if (!opened) return { wanted: [], made: [] };
			const { repository } = opened;
			const wanted = leadsTo(name, repository.rootPath) ? [name] : [];
			const created = await real.service
				.createWorktree(repository, "new")
				.catch(() => null);
			const made = NAMES.filter((each) =>
				git(folders[each], "branch", "--list", "new"),
			);
			if (created) {
				git(created.path, "worktree", "remove", "--force", created.path);
				git(repository.rootPath, "branch", "-D", "new");
				rmSync(dirname(created.path), { recursive: true });
			}
			return { wanted, made };
		},
		/** The next call of this kind fails, whoever makes it. */
		failOnce: real.failOnce,
		deleteInside: (name: Name) =>
			rmSync(pathOf(`${name} inside`), { recursive: true }),
		/** Repairs and adds as the banner of a held move says. */
		doAsTold: async () => {
			const [, worktree, folder] = app
				.banner()!
				.match(/git worktree repair "(.+?)" in "(.+?)"/)!;
			git(folder, "worktree", "repair", worktree);
			await app.add(folder);
		},
		leadLinkTo: (name: Name) => {
			rmSync(link);
			symlinkSync(folders[name], link);
		},

		type: async (note: string) => {
			notes[placeOf(shown())] = note;
			await app.type(ids[active()], shown(), note);
		},
		/** Into the file that the session on the screen has open, if it has one. */
		edit: async (text: string) => {
			if (!screen.queryByTestId("monaco")) return;
			await typeText(app, text);
			unsaved = { place: placeOf(shown()), text };
		},
		save: async () => {
			if (!unsaved) return;
			await save(app);
			if (backend.unsaved.size > 0) return;
			texts[unsaved.place] = unsaved.text;
			unsaved = null;
		},
		/** To the question what happens to unsaved text, if that was asked. */
		answer: async (choice: "Discard" | "Cancel") => {
			if (!isAsked()) return;
			await press(app, choice);
			if (choice === "Discard") unsaved = null;
		},
		select: async (index: number) => {
			const { worktrees } = entry(active());
			await app.row(ids[active()], worktrees[index % worktrees.length].id);
		},
		reload: startAgain,
		quitAndStart: () => {
			real.quit();
			panes = {};
			return startAgain();
		},
		clean: () => {
			cleanup();
			real.clean();
		},
	};
}
export type Three = Awaited<ReturnType<typeof startWithThree>>;
