import {
	existsSync,
	realpathSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { join } from "node:path";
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
 * `rootOfA`, and is on the screen. A folder is renamed from `a` to `a2` and back.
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
	const ids = {} as Record<Name, string>;
	const first = {} as Record<Name, PersistedSavedWorkspace>;
	symlinkSync(folders.a, link);

	/** The worktree that a path is, or was before its repository was renamed. */
	const placeOf = (path: string): Place => {
		const [folder, inside] = path.slice(real.dir.length + 1).split("/");
		const outside = folder.match(/^out-(.)$/);
		if (outside) return `${outside[1] as Name} outside`;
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
		const paths = [
			folders[name],
			join(folders[name], "trees", "i"),
			at(`out-${name}`),
		];
		makeRepository(paths[0], ...paths.slice(1));
		ids[name] = await real.workspaceAt(folders[name]);
		const root = name === "a" && rootOfA === "link" ? link : folders[name];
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
	const leadsTo = (name: Name, path: string) =>
		existsSync(path) && realpathSync(path) === folders[name];
	/** Whether one of its known folders still opens a workspace. */
	const isKnown = (name: Name) => {
		const { repository, sessionsRoot } = entry(name);
		const [{ worktreeId }] = sessionsOf(name);
		return [repository.rootPath, worktreeId, sessionsRoot].some(
			(path) => !!path && leadsTo(name, path),
		);
	};

	/**
	 * Whether an open session is in the main folder where it was, and git does not
	 * list its worktree there: it was told of another place in between.
	 */
	const hasUnlisted = (name: Name) => {
		if (sessionsOf(name)[0].worktreeId !== folders[name]) return false;
		const listed = git(folders[name], "worktree", "list", "--porcelain");
		const opened = entry(name).workspaceState?.sessionsByWorktreeId ?? {};
		return Object.keys(opened).some(
			(id) => !listed.split("\n").includes(`worktree ${id}`),
		);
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

		const opened = entry(name).workspaceState?.sessionsByWorktreeId;
		for (const { worktreeId, processSessions } of sessions) {
			const place = placeOf(worktreeId);
			const running = processSessions
				.map(({ terminalSessionId }) => terminalSessionId ?? "")
				.filter((id) => backend.running.has(id));
			expect(
				running.map((id) => terminals[id]),
				`terminals in ${place}`,
			).toEqual(running.map(() => place));
			// The terminals of a session that has to wait end.
			if (opened?.[worktreeId]) {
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
			const inMain = real.registry
				.listEntries()
				.find(({ workspaceId }) => workspaceId === ids[name]);
			expect(
				{
					stateFile: saved(name).repositoryPath,
					snapshot: saved(name).snapshot.repositoryPath,
					// It knows no workspace that was not opened since it started.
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
		link,
		active,
		check,
		isKnown,
		hasUnlisted,
		root: (name: Name) => entry(name).repository.rootPath,
		isLoaded: (name: Name) => !!entry(name).workspaceState,
		/** Which repository a path leads to by now. */
		at: (path: string) => NAMES.find((name) => leadsTo(name, path)),
		hasUnsaved: () => unsaved !== null,

		/** Whether unsaved text keeps the sessions of a workspace where they are. */
		isHeld: (name: Name) =>
			!!entry(name).sessionsRoot && !!unsaved?.place.startsWith(name),
		noteOf: (place: Place) =>
			sessionsOf(place[0] as Name).find(
				({ worktreeId, note }) => note !== "" && placeOf(worktreeId) === place,
			)?.note,

		rename: (name: Name, to?: string) => {
			const was = folders[name];
			const is = at(to ?? (was === at(name) ? `${name}2` : name));
			renameSync(was, is);
			folders[name] = is;
			for (const [path, file] of Object.entries(backend.files)) {
				if (!path.startsWith(`${was}/`)) continue;
				delete backend.files[path];
				backend.files[is + path.slice(was.length)] = file;
			}
		},
		/** Git lists the inner worktree where it is now. */
		repair: (name: Name) =>
			git(
				folders[name],
				"worktree",
				"repair",
				join(folders[name], "trees", "i"),
			),
		deleteInside: (name: Name) =>
			rmSync(join(folders[name], "trees", "i"), { recursive: true }),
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
