// Whether a capability's measurements would support promoting it. Promotion
// itself is a reviewed code change; nothing reads this verdict at run time.
import type { AttentionProvider } from "../../../services/attention/types.js";
import type { Capability, CapabilityScore } from "./score.js";

export type Outcome = "eligible" | "below threshold" | "insufficient evidence";

/** Reference events needed per capability. None has been agreed yet. */
export const MINIMUM_EVIDENCE: Partial<
	Record<AttentionProvider, Partial<Record<Capability, number>>>
> = {};

const P95_LIMIT_MS = 2_000;

/** In integers: a ratio of exactly 99% must not pass on a rounding error. */
const atMost99Percent = (hits: number, of: number) => hits * 100 <= 99 * of;

export function decide(
	s: CapabilityScore,
	o: { minimum: number | undefined; runtimeModelTokens: number },
): Outcome {
	const failed =
		o.runtimeModelTokens > 0 ||
		(s.predicted > 0 && atMost99Percent(s.truePositives, s.predicted)) ||
		(s.labelled > 0 && atMost99Percent(s.truePositives, s.labelled)) ||
		(s.p95DelayMs !== null && s.p95DelayMs >= P95_LIMIT_MS);
	if (failed) return "below threshold";

	const unmeasured =
		s.labelled === 0 ||
		s.predicted === 0 ||
		s.p95DelayMs === null ||
		s.untimedMatches > 0 ||
		o.minimum === undefined ||
		s.labelled < o.minimum;
	return unmeasured ? "insufficient evidence" : "eligible";
}
