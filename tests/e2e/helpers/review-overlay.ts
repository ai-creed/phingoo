import { expect, type Page } from "@playwright/test";

/** Idempotent helper: opens the review viewer if it is not currently open. */
export async function ensureReviewOverlayOpen(page: Page): Promise<void> {
	const portal = page.getByTestId("review-expanded-portal");
	if (!(await portal.isVisible().catch(() => false))) {
		await page.getByRole("button", { name: /^open review$/i }).click();
	}
	await expect(portal).toBeVisible();
}

/** Opens the viewer, then shows the rail if the Tree toggle has it hidden. */
export async function ensureReviewRailOpen(page: Page): Promise<void> {
	await ensureReviewOverlayOpen(page);
	const rail = page.getByTestId("review-rail");
	if (!(await rail.isVisible().catch(() => false))) {
		await page.getByTestId("viewer-rail-toggle").click();
	}
	await expect(rail).toBeVisible();
}
