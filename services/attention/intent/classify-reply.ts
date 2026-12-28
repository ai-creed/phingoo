export const INTENT_RULES_VERSION = 1;

type Verdict = { intent: "waiting" | "ready" | "unknown"; rule: string };

const waiting = (rule: string): Verdict => ({ intent: "waiting", rule });
const ready = (rule: string): Verdict => ({ intent: "ready", rule });
const unknown = (rule: string): Verdict => ({ intent: "unknown", rule });

// Every pattern below runs on whole, unclipped replies: keep repetition bounded
// and never let two unbounded runs overlap.

const FENCE = /^(`{3,}|~{3,})/;

/** Blank-line blocks without fenced code, block quotes or table rows. */
function blocksOf(text: string): string[][] | null {
	const blocks: string[][] = [[]];
	let fence = "";
	for (const line of text.split("\n")) {
		const bare = line.trim();
		const mark = FENCE.exec(bare)?.[1];
		if (fence) {
			if (mark?.startsWith(fence) && mark.length === bare.length) fence = "";
		} else if (mark) {
			fence = mark;
		} else if (!bare) {
			blocks.push([]);
		} else if (!bare.startsWith(">") && !bare.startsWith("|")) {
			blocks.at(-1)?.push(line);
		}
	}
	// An unclosed fence would swallow whatever the reply ends with.
	return fence ? null : withoutIndentedCode(blocks);
}

const INDENTED = /^(?: {4}|\t)/;

/** Indented lines after a blank line are code, unless they continue a list. */
function withoutIndentedCode(blocks: string[][]): string[][] {
	const kept: string[][] = [];
	let inList = false;
	for (const block of blocks) {
		let from = 0;
		while (!inList && INDENTED.test(block[from] ?? "")) from++;
		const rest = block.slice(from);
		if (!rest.length) continue;
		inList =
			LIST_ITEM.test(rest[0] as string) ||
			(inList && /^[ \t]/.test(rest[0] as string));
		kept.push(rest);
	}
	return kept;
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
		kept.push(text.slice(from, run.index), " _ ");
		from = close + run[0].length;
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

/** A block reduced to the words the reply itself is saying. */
function proseOf(block: string[]): string {
	const text = stripInlineCode(block.join("\n"))
		// Before masking, which would take "##" and "1." for identifiers.
		.replace(MARKERS, "")
		.replace(/[‘’]/g, "'")
		.replace(/\[([^[\]\n]{0,300})\]\([^()\n]{0,500}\)/g, "$1")
		.replace(/"[^"\n]{0,500}"/g, " _ ")
		.replace(/“[^“”\n]{0,500}”/g, " _ ")
		.replace(
			/(?<![\p{L}\p{N}])'(?=\S)[^'\n]{0,200}(?<=\S)'(?![\p{L}\p{N}])/gu,
			" _ ",
		)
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

const LIST_ITEM = /^[ \t]*(?:[-*+]|\d{1,3}[.)])[ \t]+/;
const HEADING = /^[ \t]*(?:#{1,6}[ \t]|(?:\*\*|__)[^*_\n]{1,200}(?:\*\*|__)$)/;

type Sentence = {
	text: string;
	question: boolean;
	list: boolean;
	/** A heading or bold line with its answer under it. */
	intro: boolean;
	/** Set when an earlier sentence introduced this one. */
	cover?: Cover["kind"];
};

const isQuestion = (text: string) => /\?[)\]"'_]{0,3}$/.test(text);

/** Sentences of one block, with hard-wrapped lines joined back together. */
function sentencesOf(block: string[], isLast: boolean): Sentence[] {
	const lines = proseOf(block).split("\n");
	const units: {
		parts: string[];
		list: boolean;
		intro: boolean;
		closed: boolean;
	}[] = [];
	for (let i = 0; i < lines.length; i++) {
		const raw = block[i]?.trim() ?? "";
		const heading = HEADING.test(raw);
		const list = LIST_ITEM.test(block[i] ?? "");
		const line = (lines[i] as string).trim();
		if (!line) continue;
		const intro = heading && (!isLast || i < lines.length - 1);
		const open = units.at(-1);
		if (open && !open.closed && !list && !heading) {
			open.parts.push(line);
			open.closed = /[.?!:]$/.test(line);
		} else {
			units.push({
				parts: [line],
				list,
				intro,
				closed: heading || /[.?!:]$/.test(line),
			});
		}
	}
	return units.flatMap(({ parts, list, intro }) =>
		parts
			.join(" ")
			.split(/(?<=[.?!][)\]"'_]{0,3})[ \t]+/)
			.filter((text) => /[\p{L}_]/u.test(text))
			.map((text) => ({
				text: text.toLowerCase(),
				question: isQuestion(text),
				list,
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

const anyOf = (start: RegExp, patterns: RegExp[], flags = "u") =>
	new RegExp(
		`${start.source}(?:${patterns.map((p) => p.source).join("|")})\\b`,
		flags,
	);

// The only patterns that make a statement read "waiting": the agent says what
// it lacks, or a clause opens with a request to the user.
const REQUESTS = anyOf(CLAUSE, [
	/i(?:'ll| will)?(?: still| also| now)? need (?:your|you to|to know|an?|the|some|permission|approval|access)/,
	/i(?:'ll| will)?(?: still)? need\b[^.?!]{0,80}\b(?:before i can|to (?:continue|proceed|finish)|from you)/,
	/(?:i'm|i am|we're|we are)(?: still| currently| now)? (?:blocked|stuck|waiting (?:on|for)(?! (?:it|the (?:tests?|builds?|suite|ci|checks?|job))\b)|holding (?:off )?(?:on|for|until))/,
	/i(?:'ll| will)? (?:wait|hold|pause)(?: for| on| until)? (?:your?|confirmation|approval|the go-ahead)/,
	/i (?:won't|will not|can't|cannot) \p{L}+\b[^.?!]{0,60}\b(?:without|until) your?/u,
	/i(?:'ll| will) [^.?!]{0,60}\b(?:once|when|after|as soon as) you (?:confirm|approve|choose|decide|say|give)/,
	/once you(?: have|'ve)? (?:confirm|approve|choose|decide|provide|share|send|give|pick|tell)[^.?!]{0,80}\bi(?:'ll| will| can)/,
	/you(?:'ll| will)?(?: still)? (?:need|have) to\b[^.?!]{0,80}\bbefore i can/,
	/(?:please )?(?:let me know|tell me) (?:which|who|your|whether\b[^.?!]{0,80}\bor|(?:what|where|how|when|whether) (?:to|(?:i|we|it) should|you(?:'d| would)? (?:like|want|prefer)))/,
	/(?:please )?let me know (?:if|when|once) you(?:'ve| have)? (?:approve|confirm|agree)d?/,
	/(?:please )?tell me the/,
	/(?:please )?(?:reply|respond) (?:with (?:your|yes|ok|go|_ or|(?:the|an?) (?:number|letter|option|choice|name))|to (?:confirm|approve))/,
	/(?:please )?(?:confirm|choose|pick|say|approve)\b[^.?!]{0,60}\band i(?:'ll| will)/,
	/please (?:review|check|look)\b[^.?!]{0,60}\bbefore i/,
	/please (?:provide|share|send|confirm|choose|pick|select|specify|tell me|paste|give me|decide|approve|clarify|answer|advise)/,
]);
// Without "I", only a sentence that does not go on to describe the state.
const OWN_STATE =
	/^(?:still |now )?(?:blocked ?[:—–-]|(?:(?:waiting|awaiting|holding|pausing)(?: for| on| until)? (?:your?|confirmation|approval|the go-ahead)|blocked (?:on|until|by)|this(?: still)? needs your (?:approval|input|decision|confirmation|answer|go-ahead|sign-off|choice|permission))\b(?![^;:—–]{0,80}(?:,|\b(?:is|are|was|shows?|means)\b)))/;

// The phrases a finished reply may hold. Only the phrase itself is taken out;
// whatever stands beside it is still judged.
const HARMLESS = anyOf(
	WORD,
	[
		/(?:please )?let me know (?:if|whether) you(?:'d| would)? (?:like|want)/,
		/(?:please )?let me know if you (?:have|see|hit|notice|spot|find|run into) (?:(?:any|other|more|further) ){0,2}(?:questions?|feedback|comments?|concerns?|thoughts|issues?|problems?|anything(?: else| odd| wrong)?)/,
		/(?:please )?let me know (?:if|whether) (?:it|this|that|they|(?:any|every)thing) (?:works?|looks? (?:good|right|ok|okay|fine|off|wrong)|happens again|comes back|recurs|breaks)/,
		/(?:please )?let me know (?:how (?:it|this|that|they|things|everything) (?:looks?|goes?|go|works?|feels?|reads?)|what you think)/,
		/(?:please )?let me know what(?: else)? you(?:'d| would)? (?:like|want)(?: me)? to (?:do|see|build|tackle|change|work on|look at|focus on)(?: \p{L}+)? next/u,
		/(?:i'm |i am )?(?:happy|glad) to/,
		/feel free to (?:ask|reach out)(?: if you have (?:any )?questions)?/,
		/if you(?:'d| would)? (?:like|want|prefer)(?=(?: [^.?!,]{1,60})?,? i (?:can|could)\b|(?: it| that| one)?[.!]?$)/,
		/if (?:you (?:see|hit|notice|run into) (?:it|this|that|anything|another)(?: again)?|(?:it|this|that) (?:happens again|recurs|comes back)), (?:please )?(?:let me know|tell me|ping me|send me|share)/,
		// A need denied, in a sentence of one clause.
		/(?:no|nothing)(?: further| more| other| else| manual| extra)?(?: [\p{L}-]+){0,2}(?: is| are| was)? (?:needed|required|pending|blocking|blocked|outstanding)(?: from you)?(?=[^,;:—–]{0,60}$)/u,
		/(?:you )?(?:don't|doesn't|do not|does not|no longer) (?:needs?|requires?)(?: your| an?| any| the)?(?: approval| input| confirmation| permission)?(?=[^,;:—–]{0,60}$)/,
	],
	"gu",
);
const ALTERNATIVE =
	/\b(?:or|which|except|apart from|aside from|other than|besides|but|only)\b/;

/** The text without its harmless phrases, or all of it beside an alternative. */
function withoutHarmless(text: string): string {
	const rest = text.replace(HARMLESS, " _ ");
	return rest !== text && ALTERNATIVE.test(rest) ? text : rest;
}

// Matching here never means "waiting"; it only keeps a reply from reading
// "ready", so it errs towards catching too much.
const CONCERN = anyOf(WORD, [
	// The user, or someone else, has something to do.
	/you(?:rs?|rself)?|please|let me|tell me|ping|reply|respond|answer|send|paste|share|provide|clarif(?:y|ication)|report back|thumbs|welcome|say (?:the word|when|so)|(?:take|have) a look|review (?:it|this|that|the)|someone|somebody|anyone|a human|owner|admin/,
	// Something is needed or waited for.
	/need(?:s|ed|ing)?|requir(?:e|es|ed|ing|ement)|must|should|ha(?:s|ve|d) to|block(?:s|ed|ing|ers?)?|stuck|wait(?:s|ed|ing)?|await(?:s|ed|ing)?|hold(?:s|ing)?|held|paus(?:e|es|ed|ing)|pending|outstanding|until|unless|once|before|depend(?:s|ing)?|standing by|stands? (?:by|in the way)/,
	// Something is undecided.
	/approv(?:e|es|ed|als?)|permissions?|sign(?:s|ed)?[- ]off|go-ahead|green light|confirm(?:s|ed|ation)?|decid(?:e|es|ed|ing)|decisions?|choos(?:e|es|ing)|choices?|pick(?:s|ed)?|select|prefer(?:s|red|ence)?|up to|input|feedback|second opinion|question|(?:two|three|some|few|open|my|the) questions|unsure|unclear|doubts?|conflicts?|hinges?|assum(?:e|es|ed|ing|ption)|correct me|whether|could|might|may/,
	// Something is absent, failed or not done.
	/missing|lack(?:s|ed|ing)?|expired|no(?! (?:longer|errors?|warnings?|failures?|regressions?|issues?|problems?)\b)|not|\p{L}{1,8}n't|cannot|unable|never|none|nothing|nobody|without|except|apart from|aside from|other than|(?:all|everything) but|skipped|failed|still|yet|remain(?:s|ing)?|left (?:to|for|open|out)|(?:is|are|was|were|steps?|things?|items?) left|open (?:item|point|issue)|later|placeholder|by hand|manual(?:ly)?|stopped|almost|nearly|part(?:ly|ially)|half|in progress|now running/u,
	/(?:tests?|checks?|builds?|suite|lint|typecheck|ci)\b[^.?!,]{0,40}\b(?:fails?|failing|red|broken)/,
	// The agent is not finished.
	/(?:i|we)(?:'ll| will|'m going to|'re going to| am going to| are going to)|next,? i/,
]);
const INSTRUCTION = anyOf(CLAUSE, [
	/(?:just |simply )?(?:use|run|rerun|restart|rebuild|reload|try|check|test|verify|install|enable|rotate|grant|merge|push|deploy|publish|open|add|set|copy|fill|delete|reproduce|log in|sign in) (?:the|it|this|that|an?|your|_|to|into)/,
]);

/** Whether a statement could still be asking, blocking or waiting. */
function mayAsk(sentence: string): boolean {
	const rest = withoutHarmless(sentence);
	return CONCERN.test(rest) || INSTRUCTION.test(rest);
}

/** What an introduction such as "the wizard asks:" still covers. */
type Cover = { kind: "example" | "doubt"; span: "next" | "list" | "paragraph" };

const EXAMPLE =
	/(?:^|[;:—–] ?)(?:for example|for instance|eg)\b|\b(?:for example|for instance|eg):$|\b(?:wizard|dialog|prompt|form|screen|cli|app|installer|modal|banner|pop-?up|command|tool|page|menu|script|setup)(?: now| then| also| first)? (?:asks|prompts)\b[^.?!:]{0,40}:/;
// Could be the agent's own words: "as the spec says: which region?"
const REPORTED =
	/\b(?:says|reads|shows|asks|prompts|states|prints|displays|reports|notes|is now|like this|such as|as follows)(?: \p{L}+){0,2}:|\basks (?:which|what|whether|if|should|do|how|where|who|when)\b/u;

function introductionOf(text: string) {
	const example = EXAMPLE.exec(text);
	const match = example ?? REPORTED.exec(text);
	const kind: Cover["kind"] = example ? "example" : "doubt";
	return match && { kind, index: match.index };
}

/** Marks a sentence the cover reaches and returns the cover for the next one. */
function introduce(cover: Cover | null, sentence: Sentence): Cover | null {
	const { text, list, question } = sentence;
	if (
		cover &&
		(cover.span === "next" || (cover.span === "list" ? list : question))
	) {
		sentence.cover = cover.kind;
	}
	const intro = introductionOf(text);
	if (intro && text.endsWith(":")) {
		// Nothing marks where a nested list ends.
		return { kind: list ? "doubt" : intro.kind, span: "next" };
	}
	if (intro && question) return { kind: "doubt", span: "paragraph" };
	if (!cover || (cover.span === "list" && !list)) return null;
	if (list && cover.span !== "paragraph") return { ...cover, span: "list" };
	// Past any prose, a paragraph may be back to the agent's questions.
	return { kind: question ? cover.kind : "doubt", span: "paragraph" };
}

function isRequest({ text, cover }: Sentence): boolean {
	if (cover || text.startsWith("if ")) return false;
	const own = withoutHarmless(text.slice(0, introductionOf(text)?.index));
	return REQUESTS.test(own) || OWN_STATE.test(own);
}

const GO_AHEAD = anyOf(CLAUSE, [
	/(?:(?:do|would) you |(?:please )?(?:let me know|tell me) (?:if|whether) you(?:'d| would)? )?(?:want|like) me to (?:proceed|continue|go ahead|start|finish|complete|resume|retry|keep|leave|use|skip|drop|delete|remove|overwrite|do (?:that|this|it))/,
]);
const OFFERS = anyOf(
	CLAUSE,
	[
		/(?:(?:would you|do you) )?(?:want|like) me to/,
		/would it help(?: to| if i)?/,
		/(?:would you like|do you want) to (?:commit|review|see|push|open|merge|try|run|check|look)/,
		/(?:would you like|do you want) an? (?:quick |short |brief )?(?:summary|walkthrough|overview|diff|pr|pull request|commit|changelog|report|explanation|rundown)/,
		/(?:(?:would you like|do you (?:want|need|have)|are there) )?any (?:(?:other|further|more) )?(?:changes?|tweaks?|adjustments?|edits?|questions|feedback|comments|concerns|thoughts|help)/,
		/(?:do you (?:want|need)|would you like) (?:some |more )?help(?: with (?:any|some)thing(?: else)?)?/,
		/(?:(?:can|could|may) i (?:help|assist)(?: you)? with |(?:can|could) i do |is there |do you (?:want|need) |would you like )?anything else(?: (?:that )?(?:you(?:'d| would)? (?:like|want|need)(?: me to (?:do|change|add|look at))?|i can (?:do|help with)(?: for you)?))?(?:,? or is (?:that|this|it) (?:all|it|everything))?/,
		/what(?:'s| is) next/,
		/what (?:would you like|do you want|(?:else )?(?:should|can) (?:i|we))(?: me)?(?: to)?(?: (?:do|tackle|build|see|work on|look at|focus on))? next/,
	],
	"gu",
);
// Names a choice, or asks the user for something the agent lacks.
const DECISION = anyOf(CLAUSE, [
	/(?:which|what|where|how|who|when)\b[^?]{0,200}\b(?:do|would) you (?:want|like|prefer)/,
	/(?:do|would) you (?:want|like|prefer)\b[^?]{0,200}\bor(?! not)/,
	/(?:do|would) you (?:want|like|prefer) (?:the|this|that|it|them|these|those|both)\b[^?]{0,60}\b(?:kept|left|on|off|enabled|disabled|to (?:stay|be|remain))/,
	/do you prefer|should we/,
	/(?:can|could|would|will) you (?:please |also |just )?(?:confirm|provide|share|send|give|tell|paste|specify|clarify|choose|pick|decide|approve)/,
	/do you have (?:the|access to|an? (?:[\p{L}_-]+ ){0,2}(?:key|token|url|password|account|login|preference|name|value))/u,
]);
const PERMISSION = anyOf(CLAUSE, [
	/should i|shall i|shall we|can i|may i|ok(?:ay)? (?:to|if i)|is (?:that|this|it) (?:ok|okay|fine|alright)|(?:does )?(?:that|this) (?:sound|work)|sounds? good|ready (?:for me )?to (?:proceed|continue)/,
]);
const CHOICE =
	/(?:^(?:(?:and|so|also|but|or|now|then|question)[,:]? )?|[;:—–] ?)which\b|, which (?:one|option)\b|\bor\b(?! not)|\b(?:what|where|how|who|when)\b[^?]{0,200}\b(?:should|shall|to use)\b/;
const ADDRESSED =
	/\b(?:do|does|would|did|are|can|could|will|have|were|should) you\b|\byou(?:'d)? (?:want|prefer|like|need)\b|\b(?:do|can) we\b/;

/** "permission" holds unfinished work back, but may be optional after it. */
type Ask = "required" | "permission" | "offer" | "open" | "rhetorical";

function askOf(sentence: string, answered: boolean): Ask | null {
	if (GO_AHEAD.test(sentence)) return "permission";
	const rest = sentence.replace(OFFERS, " _ ");
	if (rest !== sentence) {
		return ALTERNATIVE.test(rest) || CONCERN.test(rest)
			? "permission"
			: "offer";
	}
	if (DECISION.test(sentence)) return "required";
	if (PERMISSION.test(sentence)) return "permission";
	if (CHOICE.test(sentence)) return answered ? "open" : "required";
	if (ADDRESSED.test(sentence)) return answered ? "open" : "permission";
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
	const own = text.slice(0, intro?.index);
	const ask = askOf(own, answered || heading);
	if (ask) return ask;
	if (intro) return mayAsk(own) ? "open" : null;
	// "What changed?" titles a section; "Keep the flag?" may not.
	const title = !heading || /^(?:what|why|how)\b/.test(text);
	return (answered || heading) && title ? "rhetorical" : "open";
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
	const blocks = blocksOf(text.normalize("NFC").replace(/\r/g, ""));
	if (!blocks) return unknown("intent.open-fence");

	const paragraphs: Sentence[][] = [];
	let english = false;
	let cover: Cover | null = null;
	for (const [i, block] of blocks.entries()) {
		const sentences = sentencesOf(block, i === blocks.length - 1);
		const found = wordsOf(sentences.map((s) => s.text).join(" "));
		// Checked per block: one foreign question can end a long English reply.
		if (looksForeign(found)) return unknown("intent.language");
		english ||= found.some((word) => ENGLISH.has(word));
		if (!sentences.length) continue;
		if (cover?.span === "paragraph") cover = null;
		for (const sentence of sentences) cover = introduce(cover, sentence);
		// A loose list belongs to the paragraph that introduces it.
		const previous = paragraphs.at(-1);
		if (previous && /^(?:[ \t]|[-*+] |\d{1,3}[.)] )/.test(block[0] ?? "")) {
			for (const sentence of sentences) previous.push(sentence);
		} else {
			paragraphs.push(sentences);
		}
	}
	if (!english) return unknown("intent.language");

	const statements = paragraphs.flat().filter((s) => !s.question);
	if (statements.some(isRequest)) return waiting("intent.request");

	const asks = new Set<Ask>();
	let askedEarlier = false;
	for (const [i, paragraph] of paragraphs.entries()) {
		const closing = i >= paragraphs.length - 2;
		let answered = false;
		for (const sentence of [...paragraph].reverse()) {
			if (!sentence.question) {
				if (!sentence.list && !NO_ANSWER.test(sentence.text)) answered = true;
				continue;
			}
			const ask = questionAsk(sentence, answered);
			if (!ask) continue;
			if (closing) asks.add(ask);
			// Too far up to nag about, but it may still be unanswered.
			else if (ask !== "offer" && ask !== "rhetorical") askedEarlier = true;
		}
	}
	// "Let me know if you want me to proceed" asks as much as a question does.
	const own = statements.filter((s) => !s.cover);
	if (own.some((s) => GO_AHEAD.test(s.text))) asks.add("permission");

	const completed = own.some((s) => isCompletion(s.text));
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
