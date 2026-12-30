/** Stands for a quoted span or inline code until sentences are cut. */
export const QUOTE = "\uFFFC";
/** Between two blocks, and in place of a removed one. No reply holds either. */
export const PARAGRAPH = "\f";
export const REMOVED = "\v";
export const NEW_ITEM = /\n(?=[ \t]*(?:[-*+]|\d{1,3}[.)]|#{1,6})[ \t])/;

/** Keeps the line breaks: a sentence is judged by the line it stands on. */
export const masked = (quoted: string) =>
	` ${QUOTE} ${quoted.replace(/[^\n\f]+/g, "")}`;

/** Quotations that may as well be the reply's own words between two strays. */
export type Doubt = {
	/** Whether they are taken out, or left in as the reply's own words. */
	hide: boolean;
	found: boolean;
};

type Kind = {
	open: string;
	close: string;
	tokens: RegExp;
};

const kindOf = (open: string, close: string): Kind => ({
	open,
	close,
	tokens: new RegExp(
		[
			`(?<mark>${
				open === "'" || open === "‘"
					? // Inside a word it is an apostrophe.
						`(?<![\\p{L}\\p{N}])[${open}${close}]|[${open}${close}](?![\\p{L}\\p{N}])`
					: `[${open}${close}]`
			})`,
			`(?<removed>${REMOVED})`,
			`(?<part>${PARAGRAPH}|${NEW_ITEM.source})`,
			"(?<sentence>\\n|[.?!…](?![\\p{L}\\p{N}]))",
		].join("|"),
		"gu",
	),
});
// Those that can stand inside the ones after them come first.
const KINDS = [
	kindOf('"', '"'),
	kindOf("'", "'"),
	kindOf("‘", "’"),
	kindOf("“", "”"),
];

const ALPHANUMERIC = /[\p{L}\p{N}]/u;
const TOUCHES_NEXT = new RegExp(
	`^(?:(?:…|\\.{3}|\\[…\\]) ?)?[^\\s"'“”‘’)\\].,;:!?]{0,4}(?:[\\p{L}\\p{N}]| ${QUOTE})`,
	"u",
);
const TOUCHES_LAST = new RegExp(`(?:[^\\s"'“‘*_([]|${QUOTE} )[*_]{0,3}$`);
/** A mark that is itself quoted in marks of another kind, or opens a quotation. */
const isOtherMark = (char: string, { open, close }: Kind) =>
	/["'“”‘’]/.test(char) && char !== open && char !== close;
const ENDS_SENTENCE = /[.?!…][*_)\]]{0,3}\s*$/;
// Inches or feet, a possessive, and letters left out: "let 'em", "the '90s".
const AFTER_DIGIT = /\p{N}[*_]{0,3}$/u;
const AFTER_S = /[sS][*_]{0,3}$/;
const LEFT_OUT =
	/^(?:\p{N}|(?:em|til|cause|twas|tis|bout|round|n|cos)(?![\p{L}\p{N}]))/iu;

/** What each reading of a mark costs. */
type Mark = {
	at: number;
	opens: number;
	closes: number;
	/** On top, if it closes a quotation of more than one sentence. */
	closesSentences: number;
	stray: number;
};
type Token = Mark | "removed" | "part" | "sentence";

/**
 * A stray costs one unless the mark is also written where nothing is quoted. So
 * does an end that no word touches, and one that breaks off in the middle of the
 * last of several sentences.
 */
function markAt(text: string, at: number, kind: Kind): Mark {
	const before = text.slice(Math.max(0, at - 8), at);
	const after = text.slice(at + 1, at + 14);
	const [last, next] = [before.slice(-1), after.charAt(0)];
	const isSingle = kind.open === "'" || kind.open === "‘";
	const isInnocent = ALPHANUMERIC.test(next)
		? isSingle && !ALPHANUMERIC.test(last) && LEFT_OUT.test(after)
		: AFTER_DIGIT.test(before) || (isSingle && AFTER_S.test(before));
	const cost = (
		isEnd: boolean,
		touches: RegExp,
		side: string,
		char: string,
	) => {
		if (!isEnd) return Infinity;
		return touches.test(side) || isOtherMark(char, kind) ? 0 : 1;
	};
	// Such a mark can only be the end, and need not be the end of a sentence.
	const isEndOnly = kind.open !== kind.close && !isInnocent;
	return {
		at,
		opens: cost(
			text[at] === kind.open && !ALPHANUMERIC.test(last),
			TOUCHES_NEXT,
			after,
			next,
		),
		closes: cost(
			text[at] === kind.close && !ALPHANUMERIC.test(next),
			TOUCHES_LAST,
			before,
			last,
		),
		closesSentences: isEndOnly || ENDS_SENTENCE.test(before) ? 0 : 1,
		stray: isInnocent ? 0 : 1,
	};
}

function tokensOf(text: string, kind: Kind): Token[] {
	return Array.from(text.matchAll(kind.tokens), ({ index, groups = {} }) =>
		groups.mark
			? markAt(text, index, kind)
			: groups.removed
				? "removed"
				: groups.part
					? "part"
					: "sentence",
	);
}

/**
 * The least that the marks to one side can cost, if the place is outside of a
 * quotation, or inside one that so far has a part of a sentence, more than that,
 * or more than a paragraph or list item.
 */
type Costs = [
	outside: number,
	inside: number,
	sentences: number,
	parts: number,
];

const NOTHING: Costs = [0, Infinity, Infinity, Infinity];

function readOn([out, one, more, parts]: Costs, token: Token): Costs {
	if (token === "removed") return [out, Infinity, Infinity, Infinity];
	if (token === "sentence") return [out, Infinity, Math.min(one, more), parts];
	if (token === "part") {
		const crossing = Math.min(one, more) + 1;
		return [out, Infinity, Infinity, Math.min(parts, crossing)];
	}
	const { opens, closes, closesSentences, stray } = token;
	return [
		Math.min(
			out + stray,
			one + closes,
			more + closes + closesSentences,
			parts + closes,
		),
		Math.min(one + stray, out + opens),
		more + stray,
		parts + stray,
	];
}

/** The same from the end of the text. */
function readBack([out, one, more, parts]: Costs, token: Token): Costs {
	if (token === "removed") return [out, Infinity, Infinity, Infinity];
	if (token === "sentence") return [out, more, more, parts];
	if (token === "part") return [out, parts + 1, parts + 1, parts];
	const { opens, closes, closesSentences, stray } = token;
	return [
		Math.min(out + stray, one + opens),
		Math.min(one + stray, out + closes),
		Math.min(more + stray, out + closes + closesSentences),
		Math.min(parts + stray, out + closes),
	];
}

type Span = { start: number; end: number; isSure: boolean };

/**
 * What is quoted in marks of one kind. All ways to pair them off count that cost
 * at most one more than the cheapest: what is quoted in each of them is surely
 * quoted, and what is in only some is in doubt.
 */
function quotationsIn(text: string, kind: Kind): Span[] {
	const tokens = tokensOf(text, kind);
	const behind: Costs[] = [];
	let costs = NOTHING;
	for (let i = tokens.length - 1; i >= 0; i--) {
		behind[i] = costs;
		costs = readBack(costs, tokens[i] as Token);
	}
	const most = costs[0] + 1;

	const spans: Span[] = [];
	let span: Span | null = null;
	costs = NOTHING;
	for (const [i, token] of tokens.entries()) {
		costs = readOn(costs, token);
		if (typeof token === "string") continue;
		const [outside, ...inside] = costs.map(
			(cost, state) => cost + (behind[i] as Costs)[state]!,
		) as Costs;
		const isSure = outside > most;
		if (span) span.end = token.at + 1;
		if (span && (span.isSure !== isSure || Math.min(...inside) > most)) {
			spans.push(span);
			span = null;
		}
		if (Math.min(...inside) <= most) {
			span ??= { start: token.at, end: token.at + 1, isSure };
		}
	}
	return spans;
}

/** Takes out what is quoted. What is in doubt is noted, and may be taken out. */
export function withoutQuotations(text: string, doubt: Doubt): string {
	let rest = text;
	for (const kind of KINDS) {
		const kept: string[] = [];
		let from = 0;
		for (const { start, end, isSure } of quotationsIn(rest, kind)) {
			const quoted = rest.slice(Math.max(start, from), end);
			// A few words between two marks ask nothing that the sentence does not.
			const isDoubtful =
				!isSure && /[\n\f]|[.?!…](?![\p{L}\p{N}])/u.test(quoted);
			doubt.found ||= isDoubtful;
			if (isDoubtful && !doubt.hide) continue;
			kept.push(rest.slice(from, Math.max(start, from)), masked(quoted));
			from = end;
		}
		rest = kept.join("") + rest.slice(from);
	}
	return rest;
}
