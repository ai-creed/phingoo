export const INTENT_RULES_VERSION = 8;

type Verdict = { intent: "waiting" | "ready" | "unknown"; rule: string };

const waiting = (rule: string): Verdict => ({ intent: "waiting", rule });
const ready = (rule: string): Verdict => ({ intent: "ready", rule });
const unknown = (rule: string): Verdict => ({ intent: "unknown", rule });

// Every pattern below runs on whole, unclipped replies: keep repetition bounded
// and never let two unbounded runs overlap.

const FENCE = /^(`{3,}|~{3,})/;
const INDENTED = /^[ \t]/;
const CODE_INDENT = /^(?: {4}|\t)/;
const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+/;

type Block = {
	lines: string[];
	/** Stands for the code, quote or table that was here. */
	removed: boolean;
	/** Follows earlier prose without a blank line between. */
	joined: boolean;
	/** Starts inside a list: with an item, or indented under one. */
	nested: boolean;
};

/**
 * Whether an unmarked line still belongs to the block quote above it. Markdown
 * says so of any line; here only where the quoted sentence plainly goes on,
 * because the agent may as well have gone back to its own words.
 */
const goesOnQuoting = (quoted: string, bare: string) =>
	/[\p{L}\p{N},]$/u.test(quoted) && /^\p{Ll}/u.test(bare);

/** Blocks of prose, with a marker wherever something else was taken out. */
function blocksOf(text: string): Block[] | null {
	const blocks: Block[] = [];
	let fence = "";
	let inList = false;
	let blank = true;
	let joined = false;
	/** The line above, if it is part of a block quote. */
	let quoted = "";
	for (const line of text.split("\n")) {
		const bare = line.trim();
		const mark = FENCE.exec(bare)?.[1];
		if (fence) {
			if (mark?.startsWith(fence) && mark.length === bare.length) fence = "";
			continue;
		}
		if (bare.startsWith(">") || goesOnQuoting(quoted, bare)) quoted = bare;
		else quoted = "";
		if (!bare) {
			blank = true;
			joined = false;
			continue;
		}
		const last = blocks.at(-1);
		const starts = blank || !last || last.removed;
		blank = false;
		const nested = INDENTED.test(line) || LIST_ITEM.test(line);
		const code = starts && !inList && CODE_INDENT.test(line);
		if (mark || code || quoted || bare.startsWith("|")) {
			fence = mark ?? "";
			if (!last?.removed)
				blocks.push({ lines: [], removed: true, joined, nested });
			continue;
		}
		if (starts) blocks.push({ lines: [line], removed: false, joined, nested });
		else last.lines.push(line);
		if (starts) inList &&= nested;
		inList ||= LIST_ITEM.test(line);
		joined = true;
	}
	// An unclosed fence would swallow whatever the reply ends with.
	return fence ? null : blocks;
}

/** Stands for a quoted span or inline code until sentences are cut. */
const QUOTE = "\uFFFC";
/** Between two blocks, and in place of a removed one. No reply holds either. */
const PARAGRAPH = "\f";
const REMOVED = "\v";
const NEW_ITEM = /\n(?=[ \t]*(?:[-*+]|\d{1,3}[.)]|#{1,6})[ \t])/;

/** Keeps the line breaks: a sentence is judged by the line it stands on. */
const masked = (quoted: string) =>
	` ${QUOTE} ${quoted.replace(/[^\n\f]+/g, "")}`;

// Over a line break two marks are easily no pair at all: one is a stray, or
// stands for inches or a left-out letter ("the '90s … the users'"). So there
// the words have to touch both marks, and a straight mark, which does not say
// which end it is, has to end a sentence as well. Between a curly mark and the
// words may stand bold marks, a bracket, an ellipsis or inline code.
// The same holds for a quotation longer than these.
const LOOSE_LIMIT = 500;
const LOOSE_SINGLE_LIMIT = 200;
const CURLY_QUOTATION = new RegExp(
	[
		`“(?=(?:(?:…|\\.{3}) ?)?[^\\s"'“”‘’)\\].,;:!?]{0,4}(?:[\\p{L}\\p{N}]| ${QUOTE}))`,
		"[^“”\\v]*",
		`(?<=(?:[^\\s\\p{N}"'‘*_([]|${QUOTE} )[*_]{0,3})”`,
	].join(""),
	"gu",
);
const QUOTATION = new RegExp(
	`"[^"\\n]{0,${LOOSE_LIMIT}}"|(?<![\\p{L}\\p{N}])"(?=[\\p{L}\\p{N}])[^"]{0,${LOOSE_LIMIT}}(?<=[.?!…])"(?![\\p{L}\\p{N}])`,
	"gu",
);
const SINGLE_QUOTATION = new RegExp(
	`(?<![\\p{L}\\p{N}])'(?:(?=\\S)[^'\\n]{0,${LOOSE_SINGLE_LIMIT}}(?<=\\S)|(?=\\p{L})[^']{0,${LOOSE_SINGLE_LIMIT}}(?<=[.?!…]))'(?![\\p{L}\\p{N}])`,
	"gu",
);

/** Each block's text without inline code and long or wrapped curly quotations. */
function unquoted(blocks: Block[], doubt: Doubt): string[] {
	const text = blocks
		.map(({ lines, removed }) =>
			removed
				? REMOVED
				: lines.join("\n").split(NEW_ITEM).map(stripInlineCode).join("\n"),
		)
		.join(PARAGRAPH)
		.replace(CURLY_QUOTATION, (quoted) =>
			quoted.length > LOOSE_LIMIT + 2 || /[\n\f]/.test(quoted)
				? masked(quoted)
				: quoted,
		);
	const isWide = (quoted: string) =>
		!quoted.includes(REMOVED) &&
		(quoted.includes(PARAGRAPH) || NEW_ITEM.test(quoted));
	return withoutDoubtful(text, doubt, isWide).split(PARAGRAPH);
}

/** Long quotations whose marks may as well be two strays. */
type Doubt = {
	/** Whether they are taken out, or left in as the reply's own words. */
	hide: boolean;
	found: boolean;
};

type Marks = { open: string; close: string; limit: number; marks: RegExp };
type Pair = { start: number; end: number };

const longQuotation = (
	open: string,
	close: string,
	limit: number,
	first: string,
	/** What the closing mark does not follow, as it would not be one. */
	never: string,
) => ({
	open,
	close,
	limit,
	// A single mark inside a word is an apostrophe, a double one a stray.
	marks:
		open === '"'
			? /"/g
			: new RegExp(
					`(?<![\\p{L}\\p{N}])[${open}${close}]|[${open}${close}](?![\\p{L}\\p{N}])`,
					"gu",
				),
	opens: new RegExp(
		`(?<![^\\s([{*_—–-])${open}(?=(?:(?:…|\\.{3}|\\[…\\]) ?)?[*_([]{0,3}${first}| ${QUOTE})`,
		"uy",
	),
	closes: new RegExp(
		`(?<=(?:[^\\s*_([{${never}]|${QUOTE} )[*_]{0,3})${close}(?![\\p{L}\\p{N}])`,
		"uy",
	),
});
// Not a left-out letter: "let 'em", "'til noon".
const FULL_WORD =
	"(?!(?:em|til|cause|twas|tis|bout|round|n|cos)(?![\\p{L}\\p{N}]))\\p{L}";
// After a digit a mark can stand for inches or feet.
const LONG_QUOTATIONS = [
	longQuotation('"', '"', LOOSE_LIMIT, "[\\p{L}\\p{N}]", "\\p{N}"),
	longQuotation("'", "'", LOOSE_SINGLE_LIMIT, FULL_WORD, "\\p{N}sS"),
	longQuotation("‘", "’", LOOSE_SINGLE_LIMIT, FULL_WORD, "\\p{N}sS"),
];
// Here only for those in doubt: CURLY_QUOTATION has taken out the others.
const CURLY_MARKS: Marks = {
	open: "“",
	close: "”",
	limit: LOOSE_LIMIT,
	marks: /[“”]/g,
};
// A possessive has its noun behind it, so before a pause it is more likely the
// end of a quotation, though not surely.
const MAY_CLOSE_AFTER_S =
	/(?<=[sS][*_]{0,3})['’](?=[*_]{0,3}(?:[.,;:!?)\]]|[ \t]*(?:\n|$)))/uy;

const holds = (end: RegExp, text: string, at: number) => {
	end.lastIndex = at;
	return end.test(text);
};

/**
 * The pairs that are surely quotations. That needs every mark of the text to be
 * plainly one end of a pair, or a stray one would hide what the reply itself
 * asks. A mark that does not say which end it is has to end a sentence too.
 */
function surePairs(
	text: string,
	kind: (typeof LONG_QUOTATIONS)[number],
): Pair[] {
	const pairs: Pair[] = [];
	let start: number | null = null;
	for (const { index } of text.matchAll(kind.marks)) {
		const opens = holds(kind.opens, text, index);
		const sure = holds(kind.closes, text, index);
		const closes = sure || holds(MAY_CLOSE_AFTER_S, text, index);
		if (start === null ? !opens || closes : !closes || opens) return [];
		if (start === null) {
			start = index;
			continue;
		}
		const ends =
			kind.open !== kind.close ||
			/[.?!…][*_)]{0,3}$/.test(text.slice(index - 4, index));
		if (sure && ends) pairs.push({ start, end: index + 1 });
		start = null;
	}
	return start === null ? pairs : [];
}

const ALPHANUMERIC = /[\p{L}\p{N}]/u;

/**
 * The outermost pairs that nothing rules out: they open not right after a word
 * and close not right before one, and no mark is left over.
 */
function possiblePairs(text: string, { open, close, marks }: Marks): Pair[] {
	const pairs: Pair[] = [];
	const starts: number[] = [];
	for (const { 0: mark, index } of text.matchAll(marks)) {
		const before = text.charAt(index - 1);
		const after = text.charAt(index + 1);
		const opens = mark === open && !ALPHANUMERIC.test(before);
		const closes =
			mark === close && !ALPHANUMERIC.test(after) && starts.length > 0;
		if (!opens && !closes) return [];
		// One that could be either opens where only what follows touches it.
		const touches = /[\s([{]/.test(before) && /[^\s.,;:!?)\]}]/.test(after);
		if (opens && (!closes || touches)) {
			starts.push(index);
			continue;
		}
		const start = starts.pop() as number;
		if (starts.length === 0) pairs.push({ start, end: index + 1 });
	}
	return starts.length === 0 ? pairs : [];
}

function without(
	pairs: Pair[],
	text: string,
	hidden: (quoted: string) => string = masked,
): string {
	const kept: string[] = [];
	let from = 0;
	for (const { start, end } of pairs) {
		kept.push(text.slice(from, start), hidden(text.slice(start, end)));
		from = end;
	}
	return kept.join("") + text.slice(from);
}

/** Notes the pairs in doubt, those that `counts` says, and may take them out. */
function withoutDoubtful(
	text: string,
	doubt: Doubt,
	counts: (quoted: string) => boolean = () => true,
): string {
	let rest = text;
	// The same without what stands in other marks: there a mark is a quoted one.
	let bare = text;
	for (const kind of [...LONG_QUOTATIONS, CURLY_MARKS]) {
		const doubtful: Pair[] = [];
		const others: Pair[] = [];
		for (const pair of possiblePairs(bare, kind)) {
			const isDoubtful = counts(bare.slice(pair.start, pair.end));
			(isDoubtful ? doubtful : others).push(pair);
		}
		bare = without(others, bare, (quoted) => quoted.replace(/\S/g, "_"));
		doubt.found ||= doubtful.length > 0;
		if (!doubt.hide) continue;
		rest = without(doubtful, rest);
		bare = without(doubtful, bare);
	}
	return rest;
}

/** Takes out the quotations that the loose patterns cannot judge. */
function withoutLongQuotations(text: string, doubt: Doubt): string {
	let rest = text;
	for (const kind of LONG_QUOTATIONS) {
		const pairs = surePairs(rest, kind).filter(
			({ start, end }) =>
				end - start - 2 > kind.limit || rest.slice(start, end).includes("\n"),
		);
		rest = without(pairs, rest);
	}
	return withoutDoubtful(rest, doubt);
}

function stripInlineCode(text: string): string {
	const runs = [...text.matchAll(/`+/g)];
	const byLength = new Map<number, { at: number[]; next: number }>();
	for (const run of runs) {
		const same = byLength.get(run[0].length) ?? { at: [], next: 0 };
		same.at.push(run.index);
		byLength.set(run[0].length, same);
	}
	const kept: string[] = [];
	let from = 0;
	for (const run of runs) {
		if (run.index < from) continue;
		const same = byLength.get(run[0].length);
		if (!same) continue;
		while ((same.at[same.next] ?? Infinity) <= run.index) same.next++;
		const close = same.at[same.next];
		if (close === undefined) continue;
		const end = close + run[0].length;
		kept.push(text.slice(from, run.index), masked(text.slice(run.index, end)));
		from = end;
	}
	kept.push(text.slice(from));
	return kept.join("");
}

const LEADING = "([{\"'";
const TRAILING = ".,;:!?)]}\"'";
const IDENTIFIER = /[/\\_@#=<>\d]|\p{L}\.\p{L}|\p{Ll}\p{Lu}/u;

/** Paths, URLs and names are not prose, and their dots do not end sentences. */
function maskIdentifier(token: string): string {
	let start = 0;
	let end = token.length;
	while (start < end && LEADING.includes(token[start] as string)) start++;
	while (end > start && TRAILING.includes(token[end - 1] as string)) end--;
	return IDENTIFIER.test(token.slice(start, end))
		? `${token.slice(0, start)}_${token.slice(end)}`
		: token;
}

const MARKERS = /^[ \t]*(?:(?:[-*+]|\d{1,3}[.)]|#{1,6})[ \t]+)+/gm;

/** One paragraph or list item reduced to the words the reply itself is saying. */
function proseOf(unquoted: string, doubt: Doubt): string {
	// Before masking, which would take "##" and "1." for identifiers.
	const text = withoutLongQuotations(unquoted.replace(MARKERS, ""), doubt)
		.replace(/[‘’]/g, "'")
		.replace(/\[([^[\]\n]{0,300})\]\([^()\n]{0,500}\)/g, "$1")
		.replace(QUOTATION, masked)
		.replace(/“[^“”\n]{0,500}”/g, masked)
		.replace(SINGLE_QUOTATION, masked)
		.replace(/\b(?:e\.g|i\.e|etc|vs)\./gi, "eg")
		.replace(/\*/g, "")
		// A question in parentheses is still asked.
		.replace(/\(([^()\n]{0,300}\?)[ \t]{0,3}\)/g, ". $1 ");
	return text
		.split("\n")
		.map((line) =>
			line
				.split(/([ \t]+)/)
				.map(maskIdentifier)
				.join(""),
		)
		.join("\n");
}

const words = (list: string) => new Set(list.split(" "));

const ENGLISH = words(
	"the is are was were be been and or of to you your it its this that these those for with from not can could should would will which what how why where when who have has had i we they now all any if but so let know please want like need done complete completed finished fixed added updated removed renamed implemented created committed pushed merged passed passes pass tests test changes ready before needed after do does did proceed continue confirm provide approve approval shall may",
);
// Plain-ASCII words that are common elsewhere and are not English.
const FOREIGN = words(
	"toi ban khong cua nhung duoc nay xong loi muon tat sua vao roi chua lam gi nao voi cac mot da la va de deu que el los las por para una esta pero como todos pasan terminado quieres der das und ist nicht ich du mit fur ein eine zu habe wir auch oder sind jetzt alle le les des avec dans je vous nous une et nao voce uma os il che non sono gli",
);

const wordsOf = (prose: string) =>
	prose.toLowerCase().match(/[\p{L}\p{M}]+(?:'\p{L}+)?/gu) ?? [];

function looksForeign(found: string[]): boolean {
	let english = 0;
	let foreign = 0;
	let accented = 0;
	let letters = 0;
	let otherScript = 0;
	for (const word of found) {
		if (ENGLISH.has(word)) english++;
		if (FOREIGN.has(word)) foreign++;
		if (/[^a-z']/.test(word)) accented++;
		letters += word.length;
		otherScript += word.match(/(?!\p{Script=Latin})\p{L}/gu)?.length ?? 0;
	}
	return (
		otherScript > letters * 0.05 ||
		(accented >= 2 && accented > found.length * 0.08) ||
		(foreign >= 2 && foreign * 3 >= english)
	);
}

const HEADING = /^[ \t]*(?:#{1,6}[ \t]|(?:\*\*|__)[^*_\n]{1,200}(?:\*\*|__)$)/;

type Sentence = {
	text: string;
	question: boolean;
	/** Part of a list item, including the indented lines under it. */
	list: boolean;
	/** A heading or bold line with its answer under it. */
	intro: boolean;
	/** The first sentence of a list item. */
	item: boolean;
	/** Set when an earlier sentence introduced this one. */
	cover?: Cover["kind"];
	/**
	 * Holds "only" the quote that an earlier sentence introduced, or opens a list
	 * item with it "first" and goes on in the agent's own words.
	 */
	quote?: "only" | "first";
	/** Asked by the agent or, as the introduction is in doubt, by the product. */
	doubtful?: boolean;
};

const isQuestion = (text: string) => /\?[)\]"'_]{0,3}$/.test(text);
const WORDED = new RegExp(`[\\p{L}_${QUOTE}]`, "u");
const QUOTES = `${QUOTE}(?:[\\s,]*(?:(?:and|or|then)\\s+)?${QUOTE})*`;
const QUOTED_LINE = new RegExp(`^${QUOTES}[ ,;]*$`);

/** Sentences of one block, with hard-wrapped lines joined back together. */
/** `text` is what `unquoted` made of `block`, line for line. */
function sentencesOf(
	block: string[],
	text: string,
	isLast: boolean,
	doubt: Doubt,
): Sentence[] {
	const lines = text
		.split(NEW_ITEM)
		.flatMap((t) => proseOf(t, doubt).split("\n"));
	type Unit = Pick<Sentence, "list" | "item" | "intro"> & {
		parts: string[];
		closed: boolean;
		/** A list item that holds nothing but quotes so far. */
		quoted: boolean;
	};
	const units: Unit[] = [];
	for (let i = 0; i < lines.length; i++) {
		const raw = block[i] ?? "";
		const heading = HEADING.test(raw.trim());
		const item = LIST_ITEM.test(raw);
		const line = (lines[i] as string).trim();
		if (!line) continue;
		const intro = heading && (!isLast || i < lines.length - 1);
		const closed = heading || /[.?!:]$/.test(line);
		const open = units.at(-1);
		const list = item || (INDENTED.test(raw) && (open?.list ?? true));
		const quoted = QUOTED_LINE.test(line);
		if (open && !open.closed && !item && !heading) {
			// Under a quote, a flush line may be back to the agent's own words.
			const flush = open.quoted && !INDENTED.test(raw);
			open.parts.push(flush ? `\n${line}` : line);
			open.quoted &&= quoted && !flush;
			open.closed = closed;
		} else {
			units.push({
				parts: [line],
				list,
				item,
				intro,
				closed,
				quoted: item && quoted,
			});
		}
	}
	return units.flatMap(({ parts, list, item, intro }) =>
		parts
			.join(" ")
			.split(/(?<=[.?!][)\]"'_]{0,3})[ \t]+/)
			.filter((text) => WORDED.test(text))
			.map((text, i) => ({
				text,
				question: isQuestion(text),
				list,
				item: item && i === 0,
				intro,
			})),
	);
}

/**
 * Where a clause starts. A pattern anchored here cannot match inside a
 * description such as "it shows when an agent is blocked on your input".
 */
const CLAUSE =
	/(?<=^(?:(?:now|also|still|next|question)[,:]? )?|[,;:—–(] ?| - |\b(?:and|but|so|or|then|however|because|although|though|since),? )/;
const WORD = /\b/;

const oneOf = (...forms: string[]) => `(?:${forms.join("|")})`;
const anyOf = (start: RegExp, patterns: (RegExp | string)[]) => {
	const forms = patterns.map((p) => (typeof p === "string" ? p : p.source));
	return new RegExp(`${start.source}${oneOf(...forms)}\\b`, "u");
};

// Agents also wait for their helpers, a test run or a release. So a wait is a
// request only for something from the user or for what a person gives.
const TERM = "[\\p{L}_][\\p{L}_'-]{0,29}";
const DET = "(?:the|an?|my|your|our|its|this|that|these|it|them|_)\\b";
const FINITE =
	"(?:is|are|was|were|has|have|had|will|would|can|could|may|might|must|should)\\b";
const NEW_CLAUSE =
	"(?:i|we|it|there|so|but|then|while|which|that|who|because|since|as|when|where|once|if|unless|whether|until|before|after|without)\\b";
const WORK_NOUN =
	"(?:work ?flows?|jobs?|gates?|steps?|checks?|tests?|runs?|scans?|refresh|queues?|bots?|services?|servers?|handlers?|pages?|forms?|(?!confirm|clarif|author|instruc|direc)\\p{L}{1,20}tion)\\b";
const OTHER_WORK = `(?:${TERM} {1,3})?${WORK_NOUN}(?! ${DET})`;
/** "the token today" ends the noun, but "the token refresh" is other work. */
const NOUN_END = `(?= ?(?:[.,;:!?()—–]|$)| - | {1,3}${oneOf(
	NEW_CLAUSE,
	DET,
	"(?:you|they|those|on|in|at|for|from|with|of|by|about|between|among|regarding|concerning|over|under|within|during|via|per|given|now|just|today|tonight|overnight|tomorrow|later|soon|again|here|first|next|right|still|yet|too|also|only|though|whenever|either|anyway|instead|please)\\b",
	`(?:and|or) (?! {0,2}${OTHER_WORK})`,
	// What a key does by itself.
	`to (?! {0,2}(?:refresh|renew|rotate|expire|load|sync|spread|propagate|reset|finish|take effect)\\b(?! ${DET}))`,
)})`;
/** "The key and test run" is other work, "the key and connection string" is not. */
const AND_GIVEN = `(?:and|or) (?: {0,2}(?!_)${DET}|(?! {0,2}${OTHER_WORK}(?:${NOUN_END}| {1,3}to\\b)))`;
/** Kept out of NOUN_END, which also decides what counts as an event below. */
const GIVEN_END = `(?:${NOUN_END}|(?= {1,3}(?:${AND_GIVEN}|(?:needed|required|necessary|mentioned|listed|described)\\b(?! {1,3}from\\b))))`;
/** But "a reply from you is optional" starts a clause of its own. */
const USER = `(?:(?:you|your (?:side|end))\\b(?! ${FINITE})|(?:the user|a human)(?: to\\b|${NOUN_END}))`;
const OTHERS =
	"(?:(?:sub-?)?agents?|teams?|bots?|services?|servers?|ci|qa|codex|claude|reviewers?|helpers?|managers?|owners?)\\b";
/** "approval of the plan by the team", but not "of the text written by" it. */
const FROM_OTHERS = ` {1,3}(?:from (?!${USER})|(?:(?!${NEW_CLAUSE}|(?:and|or|to) (?! {0,2}${DET}))${TERM} {1,3}){0,8}(?<!(?:ed|tten|made) )(?:(?:from|by) (?:${TERM} ){0,2}${OTHERS}|by (?:the|an?|our|another) (?!(?:end|time|deadline|weekend)\\b|(?:user|human)${NOUN_END})))`;
/** What leads from the thing waited for to something else about it. */
const LEADS_AWAY = `(?!but\\b)${NEW_CLAUSE}|${FINITE}|(?:to|by|using|no|not|nothing|never|got|and \\p{L}{2,20}ed)\\b|\\p{L}{1,30}n't`;
const wordsBefore = (sender: string) =>
	`(?:(?!${LEADS_AWAY}|(?:on|in|for|from|with|about|(?<!\\b(?:one|any|all|some|both|rest|last|round|kind) )of)\\b|\\p{L}{1,30}'${sender})${TERM},? {1,3}){0,5}`;
const GIVEN = oneOf(
	// Any word may say which key it is, but "the server response" has a sender.
	`${wordsBefore("")}(?:keys?|tokens?|credentials|passwords?|secrets?|access|permissions)(?: (?:files?|pairs?|values?|codes?|details|rights))?${GIVEN_END}`,
	`${wordsBefore(`|${OTHERS}|(?:merge|push|deploy|upload|${WORK_NOUN}) confirmation`)}${oneOf(
		"permission|approvals?|go[- ]ahead|green light|sign[- ]?offs?|consent|authori[sz]ation|clarifications?|guidance",
		// "Confirmation that the crawl ended" comes from the crawl, but "that it is
		// safe" from a person.
		`confirmations?(?! that (?:(?!(?:i|we|you|is|are|it's|be|to|can|could|may|might|must|should)\\b)${TERM} {1,3}){1,6}(?:(?!(?:need|proceed)\\b)\\p{L}{2,20}ed|done|finished|completed?|through)${NOUN_END})`,
		`(?:decisions?|choices?|preferences?|answers?|repl(?:y|ies)|feedback|yes|ok(?:ay)?|thumbs[- ]up|(?:responses?|input|comments?|instructions?|directions?)${GIVEN_END})(?! of (?:the|an?|our|another)\\b)`,
	)}(?!['-]| {1,3}(?:${WORK_NOUN}|${FINITE}))`,
);
// "The tests from you" are still a run, whoever wrote them.
const WAIT = `(?:i'm|i am|we're|we are)(?: still| currently| now)? waiting (?:on|for)(?! (?:it|the (?:tests?|builds?|suite|ci|checks?|job))\\b) {1,3}(?:that {1,3})?${oneOf(
	"your?",
	`the user's (?!${OTHER_WORK})`,
	USER,
	`(?:(?!${LEADS_AWAY})${TERM},? {1,3}){1,10}from ${USER}`,
	`${GIVEN}(?!${FROM_OTHERS})`,
)}`;

// The only patterns that make a statement read "waiting": the agent says what
// it lacks, or a clause opens with a request to the user.
const REQUESTS = anyOf(CLAUSE, [
	/i(?:'ll| will)?(?: still| also| now)? need (?:your|you to|to know|an?|the|some|permission|approval|access)/,
	/i(?:'ll| will)?(?: still)? need\b[^.?!]{0,80}\b(?:before i can|to (?:continue|proceed|finish)|from you)/,
	/(?:i'm|i am|we're|we are)(?: still| currently| now)? (?:blocked|stuck|holding (?:off )?(?:on|for|until))/,
	WAIT,
	/i(?:'ll| will)? (?:wait|hold|pause)(?: for| on| until)? (?:your?|confirmation|approval|the go-ahead)/,
	/i (?:won't|will not|can't|cannot) \p{L}+\b[^.?!]{0,60}\b(?:without|until) your?/u,
	/i(?:'ll| will) [^.?!]{0,60}\b(?:once|when|after|as soon as) you (?:confirm|approve|choose|decide|say|give)/,
	/once you(?: have|'ve)? (?:confirm|approve|choose|decide|provide|share|send|give|pick|tell)[^.?!]{0,80}\bi(?:'ll| will| can)/,
	/you(?:'ll| will)?(?: still)? (?:need|have) to\b[^.?!]{0,80}\bbefore i can/,
	/(?:please )?(?:let me know|tell me) (?:who|your(?! (?:thoughts|feedback|comments|opinion|take)\b))/,
	/(?:please )?let me know (?:if|when|once) you(?:'ve| have)? (?:approve|confirm|agree)d?/,
	/(?:please )?tell me (?:the|when to)/,
	/(?:please )?(?:reply|respond) (?:with (?:your|yes|ok|go|_ or|(?:the|an?) (?:number|letter|option|choice|name))|to (?:confirm|approve))/,
	// "Say the word and I'll …" offers something the work can do without.
	/(?:please )?(?:confirm|choose|pick|say(?! (?:the word|so)\b)|approve)\b[^.?!]{0,60}\band i(?:'ll| will)/,
	/please (?:review|check|look)\b[^.?!]{0,60}\bbefore i/,
	/please (?:provide|share|send|confirm|choose|pick|select|specify|tell me|paste|give me|decide|approve|clarify|answer|advise)(?! (?:me )?(?:any|(?:your )?(?:thoughts|feedback))\b)/,
]);
// Without "I", only a sentence that does not go on to describe the state.
const OWN_STATE =
	/^(?:still |now )?(?:blocked ?[:—–-]|(?:(?:waiting|awaiting|holding|pausing)(?: for| on| until)? (?:your?|confirmation|approval|the go-ahead)|blocked (?:on|until|by)|this(?: still)? needs your (?:approval|input|decision|confirmation|answer|go-ahead|sign-off|choice|permission))\b(?![^;:—–]{0,80}(?:,|\b(?:is|are|was|shows?|means)\b)))/;

/** "changes", "any other changes", "any tweaks or changes" */
const several = (noun: string) => {
	const some =
		"(?:(?:any|some|a few|more|other|another|further) ){0,2}(?:small |minor )?";
	return `${some}${noun}(?: (?:or|and) ${some}${noun})?`;
};
const TOPIC =
	"(?:questions?|feedback|comments?|concerns?|thoughts|suggestions)";
const CHANGE =
	"(?:changes?|tweaks?|adjustments?|edits?|improvements?|revisions?)";
const WORK =
	"(?:it|this|that|them|these|everything|(?:the|these|this|my) (?:changes?|work|fix|diff|code|branch))";
const PULL_REQUEST =
	"(?:open|create|draft|raise) (?:an?|the) (?:draft )?(?:pr|pull request)";
/** What an agent offers to do on top of finished work. */
const EXTRA = oneOf(
	`(?:commit(?: and push)?|push)(?: ${WORK})?`,
	PULL_REQUEST,
	"(?:add|write|draft|include) (?:(?:an?|some|more|another|a few|further) )?(?:quick |short |unit |extra )?(?:tests?|test cases?|docs|documentation|benchmarks?|changelog entry|release notes|comments|examples?|summary)(?: for (?:it|this|that|these))?",
	"(?:adjust|tweak|change|rename|refine|polish|expand|shorten) (?:it|this|that|them|these|anything|something|things|the (?:wording|names?|naming|copy|text|layout|style|format|colou?rs?|docs))(?: further)?",
	`(?:explain|summarize|walk (?:you )?through) (?:anything|any of (?:it|this|that)|${WORK})`,
	`make ${several(CHANGE)}`,
	"help with anything else",
);
const YOU_WANT = "you(?:'d| would)? (?:want|like|prefer)";
/** "want a summary", "like me to commit", "need anything else" */
const WANTED = `(?:want|like|need|prefer) ${oneOf(
	several(CHANGE),
	"(?:(?:an?|the|some|more|another) )?(?:quick |short |brief )?(?:summary|walkthrough|overview|diff|pr|pull request|changelog|benchmark|report|explanation|rundown|recap|demo|tests?|docs)(?: of (?:the|these|this|my) (?:changes|code|diff|work|fix))?",
	"a different (?:name|wording|style|layout|colou?r|format|approach)",
	"(?:any |some |more )?help(?: with (?:any|some)thing(?: else)?)?",
	"(?:any|some)thing(?: else)?(?: (?:changed|adjusted|tweaked|added|different))?",
	`me to ${EXTRA}`,
	`to ${oneOf(PULL_REQUEST, "commit", `(?:commit|push|review|see|check|look at|try|go (?:over|through)) (?:${WORK}|the (?:tests?|results?|output|pr))`)}`,
)}`;
const FOUND = `(?:have|see|hit|notice|spot|find|run into) (?:${several(`(?:${TOPIC}|issues?|problems?|trouble)`)}|(?:any|some)thing(?: else)?(?: odd| wrong| off| strange| unexpected)?)`;
const DO = "(?:do|see|build|tackle|change|work on|look at|focus on|help with)";
const SHALL_I =
	"(?:(?:would you like|do you want)(?: me)? to|(?:should|can|shall) (?:i|we))";
const LET_ME_KNOW = "(?:please |just )?let me know";

// The only remarks and questions a finished reply may address to the user. Each
// form is a whole sentence and holds no open slot, so that added words such as
// "before I merge" make it an ordinary sentence.
const COURTESY = new RegExp(
	`^(?:${oneOf(
		`${LET_ME_KNOW} (?:if|whether) you(?:'d| would)? (?:${WANTED}|${FOUND})(?:,? (?:or|and) (?:if )?(?:you(?:'d| would)? )?(?:${WANTED}|${FOUND}))?`,
		`${LET_ME_KNOW} (?:if|whether) (?:it|this|that|they|(?:any|every)thing) (?:works?(?: for you)?|looks? (?:good|right|ok|okay|fine|off|wrong|odd)|happens again|comes back|recurs|breaks)`,
		`${LET_ME_KNOW} (?:how (?:it|this|that|they|things|everything) (?:looks?|goes?|works?|feels?|reads?)|how you like (?:it|this)|what you think|your (?:thoughts|feedback))`,
		`${LET_ME_KNOW} what (?:${YOU_WANT}(?: me)? to ${DO} next|else ${YOU_WANT}(?: me)? to ${DO})`,
		`(?:(?:(?:i'm|i am|i'd be) )?(?:happy|glad) to|i (?:can|could)(?: also)?) ${EXTRA}(?:,? if (?:needed|useful|helpful|${YOU_WANT}(?: (?:it|that|one|them))?))?`,
		`if ${YOU_WANT}(?: (?:it|that|one)| ${several(CHANGE)}| a (?:summary|benchmark|test))?, i (?:can|could)(?: also)? (?:${EXTRA}|(?:add|write|make) (?:one|it|that|them)|do (?:that|it|so))`,
		`feel free to (?:ask|reach out)(?: if you have ${several(TOPIC)})?`,
		"if (?:you (?:see|hit|notice|run into) (?:it|this|that|anything|another)(?: again| else| odd)?|(?:it|this|that) (?:happens again|recurs|comes back)), (?:please )?(?:let me know|tell me|ping me|send me the (?:logs?|output|error|trace))",
		// A need denied.
		"no (?:(?:further|more|other|additional|manual|extra) )?(?:action|approval|input|confirmation|changes?|work|setup|migration)(?: (?:is|are))? (?:needed|required|pending|outstanding)(?: from you)?",
		"nothing(?: else| more| further)?(?: is)? (?:needed|required|pending|outstanding|blocked|blocking (?:it|this|the (?:release|build|merge|deploy)))(?: from you)?",
		"you (?:don't|do not|won't) need to (?:do|change|run|install|configure) anything(?: else| more| further)?",
		"the (?:app|tool|cli|script|command|agent|page|screen) no longer (?:needs|requires) (?:your |any |an? )?(?:approval|input|confirmation|permission)(?: for (?:reads|writes|it|this|that))?",
	)}[.!]{0,3}|${oneOf(
		`(?:(?:do|would) you )?${WANTED}`,
		`(?:(?:do you have|are there) )?${several(`(?:${TOPIC}|${CHANGE})`)}`,
		`(?:(?:is there|do you (?:want|need)|would you like) )?anything else(?: (?:that )?${YOU_WANT}(?: me to (?:do|change|add|look at))?| i can (?:do|help with)(?: for you)?)?(?:,? or is (?:that|this|it) (?:all|it|everything))?`,
		"(?:can|could|may) i (?:help|assist)(?: you)? with anything else(?:,? or is that all)?",
		"what(?:'s| is) next",
		`what ${SHALL_I} ${DO} next`,
		`what else ${SHALL_I} ${DO}(?: next)?`,
	)}[?]{1,3})$`,
);

// Matching here never means "waiting"; it only keeps a reply from reading
// "ready", so it errs towards catching too much.
const CONCERN = anyOf(WORD, [
	// The user, or someone else, has something to do.
	/you(?:rs?|rself)?|please|let me|tell me|(?:happy|glad) to|feel free|i can|ping|reply|respond|answer|send|paste|share|provide|clarif(?:y|ication)|report back|thumbs|welcome|say (?:the word|when|so)|(?:take|have) a look|review (?:it|this|that|the)|someone|somebody|anyone|a human|owner|admin/,
	// Something is needed or waited for.
	/need(?:s|ed|ing)?|requir(?:e|es|ed|ing|ement)|must|should|ha(?:s|ve|d) to|block(?:s|ed|ing|ers?)?|stuck|wait(?:s|ed|ing)?|await(?:s|ed|ing)?|hold(?:s|ing)?|held|paus(?:e|es|ed|ing)|pending|outstanding|until|unless|once|before|depend(?:s|ing)?|standing by|stands? (?:by|in the way)/,
	// A step is held back. "Shown when empty" tells of a state, not of a step.
	/proceed(?:s|ing)?|continu(?:e|es|ed|ing)|go(?:es|ing)? ahead|so (?:that )?(?:i|we)|when(?! empty\b)|after/,
	// Something is undecided.
	/approv(?:e|es|ed|als?)|permissions?|sign(?:s|ed)?[- ]off|go-ahead|green light|confirm(?:s|ed|ation)?|decid(?:e|es|ed|ing)|decisions?|choos(?:e|es|ing)|choices?|pick(?:s|ed)?|select|prefer(?:s|red|ence)?|up to|input|feedback|second opinion|question|(?:two|three|some|few|open|my|the) questions|unsure|unclear|doubts?|conflicts?|hinges?|assum(?:e|es|ed|ing|ption)|correct me|whether|could|might|may/,
	// Something is absent, failed or not done.
	/missing|lack(?:s|ed|ing)?|expired|no(?! (?:longer|errors?|warnings?|failures?|regressions?|issues?|problems?)\b)|not|\p{L}{1,8}n't|cannot|unable|never|none|nothing|nobody|without|except|apart from|aside from|other than|(?:all|everything) but|skipped|failed|still|yet|remain(?:s|ing)?|left (?:to|for|open|out)|(?:is|are|was|were|steps?|things?|items?) left|open (?:item|point|issue)|later|placeholder|by hand|manual(?:ly)?|stopped|almost|nearly|part(?:ly|ially)|half|in progress|now running/u,
	/(?:tests?|checks?|builds?|suite|lint|typecheck|ci)\b[^.?!,]{0,40}\b(?:fails?|failing|red|broken)/,
	// The agent is not finished.
	/(?:i|we)(?:'m going to|'re going to| am going to| are going to)|will|'ll|next,? i/,
	// Something else is at work, or its turn comes: a finished step is then not
	// the end. Only after a pronoun is "'s" a verb, as in "it's", not "lexer's".
	/(?:is|are|am|(?:it|that|there|here)'s|(?:they|we|you)'re|i'm) (?:(?:now|still|also|already|currently|just|all|both|being|back|\p{L}{1,20}ly) ){0,3}(?!(?:(?:any|every|some|no)thing|passing|working(?! (?:on|through)))\b)(?:\p{L}{2,20}ing|on (?:it|them|(?:its|their|the) (?:first|second|third|fourth|fifth|next|last|final))|with (?:its|their|the|an?|another|one) (?:[\p{L}'-]{1,20} ){0,2}(?!(?:oth|und|ov)ers?\b)(?:(?:sub-?)?agents?|[\p{L}-]{2,30}ers?))/u,
	/under (?:\p{L}{1,20} )?review|under ?way|in (?:the background|flight|the works)|so far/u,
	/(?:has|have|just|now) (?:started|begun)|(?:ci|reviews?|suite|pipeline|(?:re)?builds?|runs?|tests?) (?:started|began)|(?<!getting )started(?=[ .!]{0,3}$)|(?:comes?|goes|runs?|is|are|up) next|next, |(?<!as )follows?(?=[ .,;!]{0,3}$)/,
]);
// The same without "is". "Indexing is faster" tells of a feature instead, and
// "…, keeping the old format" of the finished step, but not with a "now".
const ONGOING = anyOf(
	/(?<=^(?:(?:now|also|still|next|then|\p{L}{2,20}ly),? )?|; ?)/u,
	[
		/(?!(?:(?:any|every|some|no)th|str|dur|exist)ing\b)\p{L}{2,20}ing {1,3}(?!(?:is|are|was|were|has|have|works?)\b)[\p{L}_]{1,30}/u,
	],
);
const HANDED_ON = anyOf(CLAUSE, [
	/(?:(?:i|we)(?:'ve| have)? (?:(?:also|now|just|already|then) )?)?(?:started|launched|dispatched|kicked off|spawned|queued|triggered|sent|handed|asked)|on to/,
	/\p{L}{2,20}ing (?:[\p{L}_'-]{1,30} {1,3}){0,6}now(?=[ .!]{0,3}$)/u,
]);
const INSTRUCTION = anyOf(CLAUSE, [
	/(?:just |simply )?(?:use|run|rerun|restart|rebuild|reload|try|check|test|verify|install|enable|rotate|grant|merge|push|deploy|publish|open|add|set|copy|fill|delete|reproduce|log in|sign in) (?:the|it|this|that|an?|your|_|to|into)/,
]);

/** Whether a statement could still be asking, blocking or waiting. */
const mayAsk = (text: string) =>
	!COURTESY.test(text) &&
	[CONCERN, INSTRUCTION, ONGOING, HANDED_ON].some((p) => p.test(text));

/** What an introduction such as "the wizard asks:" still covers. */
type Cover = {
	kind: "example" | "doubt";
	span: "next" | "list" | "paragraph";
	/** Used up by a quote until the next list item. */
	spent?: boolean;
};

const EXAMPLE =
	/(?:^|[;:—–] ?)eg\b|\b(?:for example|for instance|eg):|^(?:(?:here (?:is|are)|some|an?|a few|more|new|two|three) ){0,2}examples?:|\b(?:wizard|dialog|prompt|form|screen|cli|app|installer|modal|banner|pop-?up|command|tool|page|menu|script|setup)(?: now| then| also| first)? (?:asks|prompts):/;
// Could be the agent's own words: "as the spec says: which region?"
const REPORTED =
	/\b(?:says|reads|shows|asks|prompts|states|prints|displays|reports|notes|is now|like this|such as|as follows)(?: (?:this|you|the user|(?:\p{L}+ ){0,2}(?:questions?|things)))?:|\basks (?:which|what|whether|if|should|do|how|where|who|when)\b|^for (?:example|instance),/u;

// "The wizard asks on first run:", but not "asks for a region:", where the agent
// may go on to ask, nor "the prompts in the wizard:". Only the colon matches, as
// the words before it are the agent's own.
const ASKS_AT_LENGTH =
	/(?<=\b(?:asks|(?<!\b(?:the|these|those|all|both|some|new|old|your|my|our|its|two|three|\p{L}{1,20}ed) )prompts),? (?!(?:for|about)\b)[^:]{1,200}):/u;

function introductionOf(text: string) {
	const example = EXAMPLE.exec(text);
	const match = example ?? REPORTED.exec(text) ?? ASKS_AT_LENGTH.exec(text);
	const kind: Cover["kind"] = example ? "example" : "doubt";
	return match && { kind, index: match.index };
}

/** Quotes that open a sentence or stand right behind an introduction. */
const LEADING_QUOTES = new RegExp(`(^|:|\\beg,?)\\s*${QUOTES}\\s*`, "g");

/** Cuts a sentence behind every quote that an introduction opens. */
function cutAfterQuotes(sentence: Sentence, cover: Cover | null): Sentence[] {
	const { question, list, item } = sentence;
	const plain = (part: string) => part.replaceAll(QUOTE, "_").toLowerCase();
	const covered = item && cover !== null && cover.span !== "paragraph";
	// Not cut from an item's quote, a courtesy keeps the reply in doubt.
	const courtesy = (part: string) => !question && COURTESY.test(plain(part));
	const [quotes = "", flush] = sentence.text.split(" \n");
	if (covered && flush && !courtesy(flush)) {
		const own = { ...sentence, text: flush, list: false, item: false };
		return [
			{ ...sentence, text: plain(quotes), question: false, quote: "only" },
			...cutAfterQuotes(own, null),
		];
	}
	const text = sentence.text.replace("\n", "");
	const parts: Sentence[] = [];
	let quote: Sentence["quote"];
	let from = 0;
	let seen = 0;
	for (const found of text.matchAll(LEADING_QUOTES)) {
		const opens = !found[1];
		const end = found.index + found[0].length;
		const introduced = opens
			? covered || (cover?.span === "next" && !list)
			: introductionOf(plain(text.slice(seen, end)));
		seen = end;
		if (!introduced) continue;
		const rest = text.slice(end);
		const more = WORDED.test(rest);
		// `"EU" or US?` and `"exit 1" and fails` go on behind the quote.
		const alternative = question && /^or\b/.test(rest);
		const inItem = opens && covered;
		if (inItem) {
			quote = alternative || (question && !more) ? "only" : "first";
			if (courtesy(rest)) continue;
		}
		if (more) {
			const goesOn = !/^\p{Lu}/u.test(rest);
			if (question && !inItem ? alternative : goesOn) continue;
		} else if (question || !opens) continue;
		if (opens) quote = "only";
		const said = plain(text.slice(from, end)).trim();
		parts.push({ ...sentence, text: said, question: false, quote });
		quote = undefined;
		from = end;
	}
	const left = text.slice(from);
	if (WORDED.test(left)) parts.push({ ...sentence, text: plain(left), quote });
	return parts;
}

/** Marks a sentence the cover reaches and returns the cover for the next one. */
function introduce(from: Cover | null, sentence: Sentence): Cover | null {
	const { text, list, question, quote } = sentence;
	if (from && quote === "only") {
		sentence.cover = from.kind;
		return list ? { ...from, span: "list", spent: true } : null;
	}
	// A flush line right under an item may be back to the agent's own words.
	const left = from?.span === "list" && !list;
	const cover: Cover | null = left
		? { kind: "doubt", span: "paragraph" }
		: from;
	const spent = quote === "first" || cover?.spent;
	if (cover && spent) {
		sentence.doubtful = question && cover.kind === "doubt";
	} else if (cover && (cover.span !== "paragraph" || question)) {
		sentence.cover = cover.kind;
	}
	const intro = introductionOf(text);
	if (intro && text.endsWith(":")) {
		// Nothing marks where a nested list ends.
		return { kind: list ? "doubt" : intro.kind, span: "next" };
	}
	if (intro && question) return { kind: "doubt", span: "paragraph" };
	if (!cover) return null;
	if (list && cover.span !== "paragraph") {
		return { ...cover, span: "list", spent };
	}
	// Past any prose, a paragraph may be back to the agent's questions.
	return { kind: question ? cover.kind : "doubt", span: "paragraph" };
}

const GO_AHEAD = anyOf(CLAUSE, [
	/(?:(?:do|would) you |(?:please )?(?:let me know|tell me) (?:if|whether) you(?:'d| would)? )?(?:want|like) me to (?:proceed|continue|go ahead|start|finish|complete|resume|retry|keep|leave|use|skip|drop|delete|remove|overwrite|do (?:that|this|it))/,
]);
// Asks what to do at all, which names neither a choice nor a missing input.
const OPEN_ENDED =
	/\bwhat(?:'s| is) next\b|\bnext(?: (?:steps?|tasks?|thing|move|item|one|up)\b|[ .?!]{0,3}$)|\bfrom here\b|\b(?:what|which|where|who) else\b|\b(?:to|(?<!before )(?:i|we|you)) (?:proceed|continue|go (?:on|ahead)|move (?:on|forward|ahead))\b|\b(?:what|which|where|how|when)\b[^?]{0,120}\b(?:to|i|we) (?:do|start|begin|tackle|pick up|work on|focus on|look at|see|handle (?:it|this|that))(?: with)?(?: now| first| then| today| instead| about (?:it|this|that))?[ .?!]{0,3}$/;
// "what you need the flag to do", "what to change, the name or the icon"
const NAMED =
	"(?: {1,2}(?:the|this|that|these|those|it|them|your|an?|_)\\b| ?[,;:—–] [^?]{1,80}\\bor\\b)";
// Asks for whatever is left to do, which no work waits for.
const FOLLOW_UP = anyOf(CLAUSE, [
	/what else/,
	`what (?:comes next|(?:${YOU_WANT}(?: me)? to|${SHALL_I}) ${DO} now)(?=[ .?!]{0,3}$)`,
	`what(?: do)? you need\\b(?!(?: me to \\p{L}+(?: with)?)?${NAMED})`,
]);
// "what should change", "what you'd like me to adjust", "what changes you want"
const FEEDBACK = anyOf(CLAUSE, [
	`what ${oneOf(
		"(?:changes|edits|tweaks|adjustments|improvements)",
		"(?:(?:i|we|you|you'd|me|us|should|would|could|want|like|need|think|see|to|be|do) ){1,8}(?:(?:chang|improv|revis|refin)ed?|(?:adjust|tweak|edit|polish|fix|rework)(?:ed)?|updated?|different(?:ly)?)",
	)}\\b(?! to\\b|${NAMED})`,
]);
// Another question beside an open one.
const ASKS_MORE = anyOf(CLAUSE, [
	/(?:(?:please )?(?:let me know|tell me) )?(?:which|whether|what|where|who|how|should|shall|can|may|do|when (?:to|should|can|do))/,
]);
const STEP_WAITS = /\b(?:before|until|once|so)(?: that)? (?:i|we)\b/;
/** Whether the open question that the pattern finds is all a text asks. */
const asksOnly = (pattern: RegExp, text: string) =>
	pattern.test(text) &&
	!STEP_WAITS.test(text) &&
	!ASKS_MORE.test(text.replace(pattern, "_"));

// "you" plus a wish, in the word order of a question or of a statement.
const WISH =
	"(?:(?:do |would )?you (?:want|prefer)|would you like|you(?:'d| would) (?:want|like|prefer))";
// Names a choice, or asks the user for something the agent lacks.
const DECISION = anyOf(CLAUSE, [
	String.raw`(?:which|where|who)\b[^?]{0,200}\b${WISH}`,
	String.raw`what (?!(?:do|would|else|other|more|kind|sort|changes?|features?|improvements?)\b)\p{L}+ ${WISH}`,
	String.raw`(?:what|how)\b[^?]{0,200}\b${WISH} (?:me to \p{L}+ (?:with )?)?(?:the|this|that|these|those|it|them|your)`,
	// "Tabs or spaces" asks; "tests or docs too" offers more.
	String.raw`(?:whether )?${WISH} (?:to (?:keep|leave|use|drop|delete|remove|replace|store|split|call|name|go with|stick with)|(?!(?:me|us|to|an?|any|some|more|help|another|further|additional|anything|something|other|extra)\b)\S+)\b[^?]{0,200}\bor\b(?! not\b)(?![^?]{0,200}\b(?:too|as well|also|next)\b)`,
	String.raw`(?:whether )?${WISH} (?:the|this|that|it|them|these|those|both)\b[^?]{0,60}\b(?:kept|left|enabled|disabled|to (?:stay|be|remain)|(?:on|off)(?= by default|[ .?!]{0,3}$))`,
	/do you (?:prefer|approve(?! of\b))|should we (?:drop|delete|remove|keep|use|replace|support|allow|store)/,
	/whether (?:to|(?:i|we|it) should)\b[^?]{0,200}\bor\b(?! not\b)/,
	/(?:can|could|would|will) you (?:please |also |just )?(?:(?:provide|share|send|give me|tell me|paste|specify|clarify|choose|pick|decide|approve)(?: me| us)? (?:the|your|an?|which|what|where|who|how|whether|one|it|them|access|credentials|permission|_)|confirm (?:the|your|which|what|where|who|how|whether)\b(?![^?]{0,200}\b(?:works?|is|are|looks?|runs?|pass(?:es)?)\b))/,
	/do you have (?:the|access to|an? (?:[\p{L}_-]+ ){0,2}(?:key|token|url|password|account|login|preference|name|value))/u,
]);
// Asks about something extra, in words that no closed form allows.
const OPTIONAL = anyOf(CLAUSE, [
	/(?:whether )?(?:(?:(?:do|would) )?you(?:'d| would)? )?(?:want|like|need|prefer) (?:me to|to|an?|any|some|more|help|another|further|(?:any|some)thing)/,
	/(?:(?:is there|are there|do you have) )?any(?:thing)?|would it help/,
]);
const HELD_BACK = /\bor\b|\b(?:before|until|once|so)(?: that)? (?:i|we)\b/;
const PERMISSION = anyOf(CLAUSE, [
	/should (?:i|we)|shall i|shall we|(?:can|may) i(?! (?:help|assist)\b)|whether (?:to|(?:i|we) should)|ok(?:ay)? (?:to|if i)|is (?:that|this|it) (?:ok|okay|fine|alright)|(?:does )?(?:that|this) (?:sound|work)|sounds? good|ready (?:for me )?to (?:proceed|continue)/,
]);
const CHOICE =
	/(?:^(?:(?:and|so|also|but|or|now|then|question)[,:]? )?|[;:—–] ?)which\b|, which (?:one|option)\b|\bshould (?:the|it|this|that|these|those|they)\b[^?]{0,200}\bor\b(?! not\b)|\b(?:what|where|how|who|when)\b[^?]{0,200}\b(?:should|shall|to use)\b|^(?:what|where|how) to\b/;
// Not "…, or should I change it?", where a second question follows.
const EITHER =
	/\bor\b(?! (?:not|so|is|are|do|does|did|should|shall|would|can|could|will|any|anything|something|whatever|later|wait|leave)\b)/;
const WISHES = /\byou(?:'d| would)? (?:want|prefer|like|need)\b/;
const ADDRESSED =
	/\b(?:do|does|would|did|are|can|could|will|have|were|should) you\b|\b(?:do|can) we\b/;

/** "permission" holds unfinished work back, but may be optional after it. */
type Ask = "required" | "permission" | "offer" | "open" | "rhetorical";

function askOf(text: string, answered: boolean): Ask | null {
	if (GO_AHEAD.test(text)) return "permission";
	if (asksOnly(FOLLOW_UP, text)) return "open";
	if (OPEN_ENDED.test(text)) return answered ? "open" : "permission";
	if (DECISION.test(text)) return "required";
	if (OPTIONAL.test(text)) return HELD_BACK.test(text) ? "permission" : "open";
	if (PERMISSION.test(text)) return "permission";
	const wishes = WISHES.test(text);
	if (CHOICE.test(text) || (!wishes && EITHER.test(text))) {
		return answered ? "open" : "required";
	}
	if (wishes || ADDRESSED.test(text)) return answered ? "open" : "permission";
	return null;
}

/** What a question asks of the user, or null for an example of one. */
function questionAsk(
	{ text, cover, intro: heading }: Sentence,
	answered: boolean,
): Ask | null {
	const intro = introductionOf(text);
	if (cover === "example") return null;
	if (cover === "doubt" || intro?.kind === "doubt") return "open";
	if (COURTESY.test(text)) return "offer";
	const own = text.slice(0, intro?.index);
	const ask = askOf(own, answered || heading);
	if (ask) return ask;
	if (!heading && mayAsk(own)) return "open";
	if (intro) return null;
	// "What changed?" titles a section; "Keep the flag?" may not.
	const title = !heading || /^(?:what|why|how)\b/.test(text);
	return (answered || heading) && title ? "rhetorical" : "open";
}

const TOLD = anyOf(CLAUSE, [
	/(?:(?:please )?(?:let me know|tell me)|please (?:provide|share|send|confirm|choose|pick|specify|decide|clarify|advise)) (?=(?:which|whether|what|where|how|when) )/,
]);

/** What a statement asks of the user, or null for no more than a doubt. */
function statementAsk({ text, cover }: Sentence): Ask | null {
	if (cover || COURTESY.test(text)) return null;
	const own = text.slice(0, introductionOf(text)?.index);
	if (own.startsWith("if ")) return null;
	const told = TOLD.exec(own);
	const asked = told ? own.slice(told.index + told[0].length) : "";
	const feedback = asksOnly(FEEDBACK, asked);
	// "Please tell me what to change" is no request, but the rest may hold one.
	const rest = feedback
		? own.slice(0, told?.index) + asked.replace(FEEDBACK, "_")
		: own;
	if (REQUESTS.test(rest) || OWN_STATE.test(rest)) return "required";
	if (GO_AHEAD.test(rest)) return "permission";
	if (feedback) return "open";
	return told && askOf(asked, false);
}

const COMPLETIONS = [
	/^(?:all )?(?:done|complete|completed|finished|fixed|implemented|merged|committed|pushed|shipped|deployed|resolved|updated|added|created|removed|renamed|refactored|applied)\b/,
	/\b(?:i|i've|i have|we|we've)(?: also| now)? (?:added|fixed|implemented|updated|created|removed|renamed|refactored|committed|pushed|merged|finished|completed|wrote|written|applied|resolved|made)\b/,
	/\b(?:tests?|checks?|build|suite|typecheck|lint)\b(?: [\p{L}_]+){0,3}? (?:pass|passes|passed|passing|are green|is green)\b/u,
	/\b(?:is|are|has been|have been|was|were)(?: now| all)? (?:done|complete|completed|finished|fixed|implemented|merged|committed|pushed|resolved|written|in place|ready)\b/,
	/^[\p{L}_' ]{0,40}\b(?:complete|completed|done|passed|fixed) ?[.!]?$/u,
];
const NOTHING_LEFT =
	/\bno (?:further|more) (?:action|changes?|work)(?: (?:is|are))? (?:needed|required)\b/;
const HEDGE_BEFORE =
	/\b(?:not|no|never|nothing|none|without|yet|almost|nearly|partly|partially|half|once|when|if|until|unless|after|before|should|will|would|can|could|may|might)\b|n't\b/;
const HEDGE_AFTER = /\b(?:if|once|unless|until|yet)\b/;

function isCompletion(sentence: string): boolean {
	if (NOTHING_LEFT.test(sentence)) return true;
	return sentence
		.split(/[;:—–]| - |, (?=but|however|although|though|except)/)
		.some((part) => {
			const clause = part.trim();
			return COMPLETIONS.some((pattern) => {
				const match = pattern.exec(clause);
				if (!match) return false;
				const end = match.index + match[0].length;
				return (
					!HEDGE_BEFORE.test(clause.slice(0, end)) &&
					!HEDGE_AFTER.test(clause.slice(end))
				);
			});
		});
}

// Prose after a question that presses it rather than answers it.
const NO_ANSWER =
	/^(?:if|please|let me know|tell me|happy to|glad to|i can|i need)\b/;

/**
 * What a finished turn's reply asks of the user. A wrong `ready` hides a
 * question and a wrong `waiting` nags, so anything doubtful is `unknown`.
 */
export function classifyReply(text: string): Verdict {
	const blocks = blocksOf(text.normalize("NFC").replace(/[\r\f\v]/g, ""));
	if (!blocks) return unknown("intent.open-fence");
	const doubt = { hide: false, found: false };
	const verdict = judge(blocks, doubt);
	if (!doubt.found) return verdict;
	const outside = judge(blocks, { hide: true, found: false });
	if (outside.intent === "waiting") return outside;
	return verdict.intent === "waiting" ? unknown("intent.long-quote") : verdict;
}

function judge(blocks: Block[], doubt: Doubt): Verdict {
	const texts = unquoted(blocks, doubt);

	const paragraphs: Sentence[][] = [];
	let english = false;
	let cover: Cover | null = null;
	const last = blocks.filter((block) => !block.removed).at(-1);
	for (const [i, block] of blocks.entries()) {
		if (block.removed) {
			// What an introduction opened was this, unless it sits inside an item.
			if (cover?.span !== "list" || !block.nested) cover = null;
			continue;
		}
		const sentences = sentencesOf(
			block.lines,
			texts[i] as string,
			block === last,
			doubt,
		);
		const found = wordsOf(sentences.map((s) => s.text).join(" "));
		// Checked per block: one foreign question can end a long English reply.
		if (looksForeign(found)) return unknown("intent.language");
		english ||= found.some((word) => ENGLISH.has(word));
		if (!sentences.length) continue;
		const goesOn = cover?.span === "list" && block.nested;
		if (cover?.span !== "next" && !goesOn) cover = null;
		const said: Sentence[] = [];
		for (const sentence of sentences) {
			if (cover && sentence.item) cover.spent = false;
			for (const part of cutAfterQuotes(sentence, cover)) {
				cover = introduce(cover, part);
				said.push(part);
			}
		}
		// A loose list belongs to the paragraph that introduces it.
		const previous = paragraphs.at(-1);
		if (previous && (block.nested || block.joined)) {
			for (const sentence of said) previous.push(sentence);
		} else {
			paragraphs.push(said);
		}
	}
	if (!english) return unknown("intent.language");

	const statements = paragraphs.flat().filter((s) => !s.question);
	const asks = new Set(statements.map(statementAsk));
	if (asks.has("required")) return waiting("intent.request");

	let askedEarlier = false;
	for (const [i, paragraph] of paragraphs.entries()) {
		const closing = i >= paragraphs.length - 2;
		let answered = false;
		for (const sentence of [...paragraph].reverse()) {
			if (!sentence.question) {
				if (!sentence.list && !NO_ANSWER.test(sentence.text)) answered = true;
				continue;
			}
			if (sentence.doubtful) asks.add("open");
			const ask = questionAsk(sentence, answered);
			if (!ask) continue;
			if (closing) asks.add(ask);
			// Too far up to nag about, but it may still be unanswered.
			else if (ask !== "offer" && ask !== "rhetorical") askedEarlier = true;
		}
	}
	// "`unit`: passed" in an introduced list may be what the log says.
	const completed = statements.some(
		(s) => !s.cover && !s.quote && isCompletion(s.text),
	);
	if (asks.has("required")) return waiting("intent.question");
	if (asks.has("permission")) {
		return completed
			? unknown("intent.permission")
			: waiting("intent.permission");
	}
	if (asks.has("open")) return unknown("intent.open-question");
	if (!completed) return unknown("intent.no-completion");
	// A completion is not enough: nothing else may look like it still asks.
	if (askedEarlier || statements.some((s) => mayAsk(s.text))) {
		return unknown("intent.may-ask");
	}
	return ready(asks.has("offer") ? "intent.offer" : "intent.completion");
}
