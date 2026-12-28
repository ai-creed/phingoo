/** What a detector is judged on, one row of the report each. */
export type Capability =
	| "working"
	| "explicit-waiting"
	| "conversational-waiting"
	| "ready"
	| "failed";
