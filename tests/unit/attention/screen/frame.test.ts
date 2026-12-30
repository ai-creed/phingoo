import { afterEach, describe, expect, it } from "vitest";
import { frameFromMirror } from "../../../../services/attention/screen/frame";
import { PtyMirror } from "../../../../services/pty-inspect/pty-mirror";

describe("frameFromMirror", () => {
	let mirror: PtyMirror | null = null;
	afterEach(() => mirror?.dispose());

	it("frameFromMirror carries viewport, cursor, alt-screen and title", async () => {
		const m = (mirror = new PtyMirror({ cols: 20, rows: 3 }));
		m.write("a\r\nb\r\nc\r\nd\x1b]0;hello\x07");
		await m.drained();
		expect(frameFromMirror(m)).toEqual({
			cols: 20,
			rows: 3,
			lines: ["b", "c", "d"],
			cursorRow: 2,
			cursorCol: 1,
			altScreen: false,
			title: "hello",
		});
		m.write("\x1b[?1049h");
		await m.drained();
		expect(frameFromMirror(m).altScreen).toBe(true);
	});

	it("gives empty lines for rows nothing was written to", async () => {
		const m = (mirror = new PtyMirror({ cols: 20, rows: 3 }));
		m.write("a");
		await m.drained();
		expect(frameFromMirror(m).lines).toEqual(["a", "", ""]);
		expect(frameFromMirror(m).title).toBeNull();
	});
});
