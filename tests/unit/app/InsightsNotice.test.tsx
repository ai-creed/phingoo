// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { InsightsNotice } from "../../../src/app/components/InsightsNotice";
import { PRODUCT_NAME } from "../../../shared/constants/brand";

afterEach(() => {
	cleanup();
	delete (window as { phingoo?: unknown }).phingoo;
});

describe("InsightsNotice", () => {
	it("names the product by its current name", async () => {
		(window as { phingoo?: unknown }).phingoo = {
			insights: {
				onNotice: () => () => {},
				checkNoticePending: () => Promise.resolve(true),
				ackNotice: vi.fn(),
			},
		};
		render(<InsightsNotice onOpenSettings={() => {}} />);
		const notice = await screen.findByRole("status");
		expect(notice.textContent).toContain(
			`${PRODUCT_NAME} now records local, content-free usage insights.`,
		);
		expect(notice.textContent).not.toMatch(/ai-?14all/i);
	});
});
