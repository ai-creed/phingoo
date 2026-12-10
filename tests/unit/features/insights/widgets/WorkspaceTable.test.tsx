import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { WorkspaceTable } from "../../../../../src/features/insights/widgets/WorkspaceTable.js";
import { emptyRunCounts } from "../../../../../src/features/insights/runStatus.js";
import type { WorkspaceRowVM } from "../../../../../src/features/insights/workspaceRows.js";

const runs = emptyRunCounts();

describe("WorkspaceTable", () => {
	it("colours the share of other usage with the neutral provider token", () => {
		const row: WorkspaceRowVM = {
			key: "w1",
			name: "w1",
			detail: "/w1",
			runs,
			mix: [{ provider: "other", tokens: 5 }],
			tokens: 5,
			costUsd: null,
		};
		const { container } = render(
			<WorkspaceTable
				rows={[row]}
				totals={{ runs, tokens: 5, costUsd: null }}
				usageDisabled={false}
			/>,
		);
		const seg = container.querySelector<HTMLElement>(".ws-share .p");
		expect(seg?.style.background).toBe("var(--provider-other)");
	});
});
