import { expect, type Page } from "@playwright/test";

/** Idempotent helper: opens the review viewer if it is not currently open. */
export async function ensureReviewOverlayOpen(page: Page): Promise<void> {
	const portal = page.getByTestId("review-expanded-portal");
	if (!(await portal.isVisible().catch(() => false))) {
		await page.getByRole("button", { name: /^open review$/i }).click();
	}
	await expect(portal).toBeVisible();
}
