/**
 * Stands in for xterm where a test is not about the screen. The real one adds
 * stylesheets that jsdom runs on every style lookup, which every role query makes
 * for each match and its ancestors.
 */
export class Terminal {
	// A changed size makes the peek look for its lowest row with text.
	rows = 0;
	options = {};
	buffer = { active: { getLine: () => undefined } };
	open() {}
	onRender() {}
	write() {}
	resize() {}
	dispose() {}
}
