import { describe, expect, it, vi } from "vitest";
import { handleNavResource } from "../../../../src/features/code-nav/monaco/handle-nav-resource.js";
import { encodeCortexUri } from "../../../../src/features/code-nav/nav/cortex-uri.js";
import { toFileUri } from "../../../../src/features/code-nav/nav/nav-file-uri.js";
import { NavHistory } from "../../../../src/features/code-nav/nav/nav-history.js";
import { NavRouter } from "../../../../src/features/code-nav/nav/nav-router.js";

function deps(over: Partial<Parameters<typeof handleNavResource>[3]> = {}) {
	const navigate = vi.fn(async () => {});
	const toast = vi.fn();
	return {
		navigate,
		toast,
		d: {
			getRouter: () => ({ navigate }),
			getActiveRef: () => ({
				workspaceId: "ws1",
				worktreeId: "/wt",
				worktreeRoot: "/wt",
			}),
			getToast: () => toast,
			outsideWorktreeUri: "cortex://outside",
			...over,
		},
	};
}

describe("handleNavResource", () => {
	it("routes a file:// target inside the worktree with selection line/column", async () => {
		const { navigate, d } = deps();
		const handled = await handleNavResource(
			toFileUri("/wt", "src/a.ts"),
			{ startLineNumber: 12, startColumn: 5 },
			"definition",
			d,
		);
		expect(handled).toBe(true);
		expect(navigate).toHaveBeenCalledWith({
			workspaceId: "ws1",
			worktreeId: "/wt",
			file: "src/a.ts",
			line: 12,
			column: 5,
			source: "definition",
		});
	});

	it("defaults file:// line/column to 1 when no selection", async () => {
		const { navigate, d } = deps();
		await handleNavResource(
			toFileUri("/wt", "src/a.ts"),
			undefined,
			"definition",
			d,
		);
		expect(navigate).toHaveBeenCalledWith(
			expect.objectContaining({ line: 1, column: 1 }),
		);
	});

	it("returns false for a file:// path outside the worktree", async () => {
		const { navigate, d } = deps();
		const handled = await handleNavResource(
			"file:///other/x.ts",
			undefined,
			"definition",
			d,
		);
		expect(handled).toBe(false);
		expect(navigate).not.toHaveBeenCalled();
	});

	it("routes a cortex:// link via its decoded location", async () => {
		const { navigate, d } = deps();
		const uri = encodeCortexUri({
			workspaceId: "ws1",
			worktreeId: "/wt",
			file: "src/b.ts",
			line: 7,
		});
		const handled = await handleNavResource(uri, undefined, "link", d);
		expect(handled).toBe(true);
		expect(navigate).toHaveBeenCalledWith(
			expect.objectContaining({ file: "src/b.ts", line: 7, source: "link" }),
		);
	});

	it("toasts and handles the outside-worktree sentinel", async () => {
		const { toast, navigate, d } = deps();
		const handled = await handleNavResource(
			"cortex://outside",
			undefined,
			"link",
			d,
		);
		expect(handled).toBe(true);
		expect(toast).toHaveBeenCalledWith("Path outside this worktree");
		expect(navigate).not.toHaveBeenCalled();
	});

	it("is gated", async () => {
		const dispatch = vi.fn();
		const confirmLeave = vi.fn().mockResolvedValue("cancel");
		const router = new NavRouter({
			history: new NavHistory({ capacity: 5 }),
			dispatch,
			toast: () => {},
			getActive: () => ({
				workspaceId: "ws1",
				worktreeId: "/wt",
				sessionId: "s1",
				currentLocation: null,
				paneTransient: false,
			}),
			confirmLeave,
		});
		const { d } = deps({ getRouter: () => router });
		const cortex = encodeCortexUri({
			workspaceId: "ws1",
			worktreeId: "/wt",
			file: "src/b.ts",
			line: 7,
		});
		expect(await handleNavResource(cortex, undefined, "link", d)).toBe(true);
		expect(
			await handleNavResource(
				toFileUri("/wt", "src/a.ts"),
				{ startLineNumber: 3, startColumn: 1 },
				"definition",
				d,
			),
		).toBe(true);
		expect(confirmLeave).toHaveBeenCalledTimes(2);
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("returns false for an unrelated scheme", async () => {
		const { navigate, d } = deps();
		const handled = await handleNavResource(
			"inmemory://model/1",
			undefined,
			"definition",
			d,
		);
		expect(handled).toBe(false);
		expect(navigate).not.toHaveBeenCalled();
	});
});
