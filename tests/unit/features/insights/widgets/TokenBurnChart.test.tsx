import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChartTooltipContent } from "../../../../../src/components/ui/chart.js";
import {
	burnSeries,
	TOKEN_BURN_CONFIG,
	TokenBurnChart,
} from "../../../../../src/features/insights/widgets/TokenBurnChart.js";

const DAY = 86_400_000;

describe("TokenBurnChart", () => {
	it("configures a neutral entry for usage of agents that no longer exist", () => {
		expect(TOKEN_BURN_CONFIG.other).toEqual({
			label: "other",
			color: "var(--provider-other)",
		});
		expect(TOKEN_BURN_CONFIG.claude.label).toBe("claude");
	});

	it("keeps only providers with tokens, in registry order with other last", () => {
		expect(
			burnSeries([
				{ other: 3, codex: 1 },
				{ claude: 2, cursor: 0 },
			]).map((p) => p.id),
		).toEqual(["claude", "codex", "other"]);
	});

	it("lists the providers that have usage in the legend", () => {
		const { container } = render(
			<TokenBurnChart
				domain={{ mode: "day", edges: [0, DAY] } as never}
				days={[{ dayStartMs: 0, tokens: { other: 3, codex: 1 } }]}
				earliestDayMs={0}
				usageDisabled={false}
			/>,
		);
		const entries = [...container.querySelectorAll(".idb-legend > span")].map(
			(n) => n.textContent,
		);
		expect(entries).toEqual(["codex", "other"]);
	});

	it("labels the tooltip row of other usage", () => {
		render(
			<ChartTooltipContent
				active
				config={TOKEN_BURN_CONFIG}
				payload={[{ dataKey: "other", value: 3 }]}
			/>,
		);
		expect(screen.getByText("other: 3")).toBeInTheDocument();
	});
});
