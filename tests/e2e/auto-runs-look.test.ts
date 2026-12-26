/**
 * What auto-runs look like in the built app, in every theme: where a board
 * row's text is drawn.
 */
import { test, expect, type Page } from "@playwright/test";
import {
	answers,
	boardRow,
	expectBoard,
	launch,
	openRepo,
	openRunsTab,
	runId,
	runIn,
	setUp,
	tearDown,
	type Harness,
} from "./helpers/auto-runs";
import { setTheme, THEMES } from "./helpers/companion";

let h: Harness;

test.afterEach(async () => {
	await tearDown(h);
});

/** How far the text of each cell of a board row runs past the cell, in px. */
function textPastCells(page: Page, id: string): Promise<number[]> {
	return boardRow(page, id).evaluate((row) =>
		[...row.children].map((cell) => {
			const range = document.createRange();
			range.selectNodeContents(cell);
			const box = cell.getBoundingClientRect();
			const past = [...range.getClientRects()].map((text) =>
				Math.max(text.right - box.right, text.bottom - box.bottom),
			);
			return Math.max(0, Math.round(Math.max(...past)));
		}),
	);
}

test("a board row's text stays in its cells", async () => {
	h = setUp();
	const long = runIn(h.repo, {
		id: runId("a1"),
		name: "long",
		state: "waiting_for_the_operator_to_decide",
		supervisor: {
			origin: "ci:build_machine_with_a_long_name.local",
			since: "2026-12-09T19:12:00.000Z",
		},
		stateSince: "2026-12-09T19:12:00.000Z",
	});
	const plain = runIn(h.repo, { id: runId("b2"), name: "plain" });
	h.stub.writeAutoRuns(answers([long, plain]));
	await launch(h);
	await openRepo(h);
	await h.app!.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()[0]!.setContentSize(1200, 900),
	);
	await openRunsTab(h.page);
	await expectBoard(h.page, [long.id, plain.id]);

	for (const theme of THEMES) {
		await setTheme(h.page, theme);
		for (const run of [long, plain]) {
			expect
				.soft(await textPastCells(h.page, run.id), `${theme} ${run.name}`)
				.toEqual([0, 0, 0, 0, 0, 0]);
		}
		// One line each: only what does not fit may wrap.
		const word = boardRow(h.page, plain.id).locator(".hw");
		expect.soft((await word.boundingBox())!.height, theme).toBeLessThan(20);
	}
});
