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

const REQUESTS = [
	/(?:^|\b(?:and|so|then),? )(?:please )?(?:let me know|tell me) (?:which|whether(?! you(?:'d| would)? (?:like|want))|where|who|what(?! you think| else| you(?:'d| would)?(?: like| want)[^.?!]{0,40}\bnext\b)|how(?! it (?:goes|works|looks))|your (?:choice|preference|decision|answer))\b/,
	/^(?:please )?let me know (?:if|when|once) you (?:approve|confirm|agree)\b/,
	/^(?:please )?tell me (?:the|your)\b/,
	/^(?:this|that|it)(?: still)? needs your (?:approval|input|decision|confirmation|answer|go-ahead|sign-off|choice|permission)\b/,
	/\bi(?: still)? need (?:your\b|you to\b|to know\b)/,
	/(?:^|[,;:] |\b(?:but|however|so|and),? )i(?:'ll| will)?(?: still)? need (?:a|an|the|some|permission|approval|access)\b/,
	/\bi(?:'ll| will)?(?: still)? need\b[^.?!]{0,80}\b(?:before i can|to continue|to proceed|to finish|from you)\b/,
	/\b(?:i'm|i am|we're|we are)(?: still| currently| now)? (?:blocked|stuck|waiting (?:on|for)|holding (?:off )?(?:on|for|until))\b/,
	/^(?:still )?blocked(?: on| until| by|:| -| —)/,
	/\bblocked (?:on|by|until) (?:your\b|you\b)/,
	/(?:^|\bi(?:'ll| will|'m| am)?(?: still| now)? )(?:waiting|awaiting|wait|hold|holding|pausing)(?: for| on| until)? (?:your\b|you\b|confirmation\b|approval\b|the go-ahead\b)/,
	/\bonce you(?: have|'ve)? (?:confirm|approve|choose|decide|provide|share|send|give|pick|tell)[^.?!]{0,80}\bi(?:'ll| will| can)\b/,
	/\bi (?:won't|will not|can't|cannot) [\p{L}]+\b[^.?!]{0,60}\b(?:without|until) you/u,
	/\bi(?:'ll| will) [^.?!]{0,60}\b(?:once|when|after|as soon as) you (?:confirm|approve|choose|decide|say|give)\b/,
	/\bplease (?:review|check|approve|look)\b[^.?!]{0,60}\bbefore i\b/,
	/\b(?:you|your)\b[^.?!]{0,80}\bbefore i can\b/,
	/\b(?:tell me|let me know) when to (?:continue|proceed|start|go)\b/,
	/^(?:please )?(?:reply|respond) (?:with|to (?:confirm|approve))\b/,
	/^(?:please )?(?:confirm|choose|pick|say|approve)\b[^.?!]{0,60}\band i(?:'ll| will)\b/,
];
const PLEASE =
	/(?:^|[,;:—] ?|\b(?:and|so|then) )please (?:provide|share|send|confirm|choose|pick|select|specify|tell me|paste|give me|decide|approve|clarify|answer|advise)\b/;
const NEEDS_NOTHING =
	/(?:\bno\b|\bnot\b|n't\b|\bnever\b|\bwithout\b)[^,;]{0,20}\bneed/;

function isRequest(sentence: string): boolean {
	if (NEEDS_NOTHING.test(sentence)) return false;
	return (
		REQUESTS.some((r) => r.test(sentence)) ||
		(PLEASE.test(sentence) && !sentence.startsWith("if "))
	);
}

// The broad test. Matching here never means "waiting"; it only keeps a reply
// from reading "ready", so it errs towards catching too much.
const CONCERN =
	/\b(?:need(?:s|ed|ing)?|requir(?:e|es|ed|ing|ement)|block(?:s|ed|ing|er|ers)?|stuck|wait(?:s|ed|ing)?|await(?:s|ed|ing)?|hold(?:s|ing)?|held|paus(?:e|es|ed|ing)|pending|approv(?:e|es|ed|al|als)|permissions?|sign(?:s|ed)?[- ]off|go-ahead|green light|confirm(?:s|ed|ation)?|decid(?:e|es|ed|ing)|decisions?|choos(?:e|es|ing)|choices?|pick(?:s|ed)?|select|prefer(?:s|red|ence)?|you(?:r|rs|'ll|'re|'ve|'d)?|please|let me know|tell me|up to|can't|cannot|unless|until|depend(?:s|ing)?|missing|reply|respond|answer|send|paste|share|provide|clarif(?:y|ication)|input|feedback|second opinion|thumbs|question|unsure|unclear|not sure|assum(?:e|es|ed|ing|ption)|correct me|ping|lack(?:s|ed|ing)?|no access|expired|by hand|manual(?:ly)?|someone|a human|owner|admin|open (?:item|point)|(?:thing|step) left|yet|remain(?:s|ing)?|left (?:to|for)|standing by|stands? (?:by|in the way)|say (?:the word|when|so)|welcome|stopped (?:before|short)|i (?:did not|didn't|have not|haven't) (?:push(?:ed)?|merged?|commit(?:ted)?|deploy(?:ed)?|publish(?:ed)?|delete[d]?|drop(?:ped)?|tag(?:ged)?|release[d]?)|take a look|have a look|review (?:it|this|that|the)|(?:run|restart|reproduce|rotate|grant|log in|sign in)\b[^.?!]{0,60}\b(?:once|then|yourself|and))\b/;

// Remarks that leave the next step to the user's choice and hold nothing back.
const OPTIONAL_REMARK = [
	/^(?:please )?let me know (?:if|whether) (?:you(?:'d| would)? (?:like|want)\b|you have (?:any )?(?:questions|feedback|concerns)\b|(?:this|that|it) (?:works|looks (?:good|right|ok|okay))\b)/,
	/^(?:please )?let me know (?:how (?:it|this|that) (?:looks|goes|works)|what you think|what(?: else)? you(?:'d| would)? (?:like|want)[^.?!]{0,40}\bnext)\b/,
	/^(?:i'm )?(?:happy|glad) to\b/,
	/^(?:i can\b[^.?!]{0,120}\bif you(?:'d| would)? (?:like|want|prefer)\b|if you(?:'d| would)? (?:like|want|prefer)\b)/,
	/^if (?:you (?:see|hit|notice|run into)|it (?:happens|recurs|comes back))\b/,
];
// A remark that also holds the next step is not optional.
const GATE =
	/\b(?:thumbs|before|until|once|when|so (?:that )?i\b|and i(?:'ll| will)|approv|confirm|proceed|continue|go ahead)/;

// What the product shows or does, told in the third person.
const PRODUCT =
	/^(?:it|this|that|they|users?|(?:the|a|each) [\p{L}-]+(?: [\p{L}-]+)?)(?: now| also| still| only| then)? (?:shows?|says?|displays?|asks?|prompts?|warns?|reads?|tells?|returns?|logs?|prints?|lets?|no longer)\b/u;
const SPEAKER = /\b(?:i|i'm|i'll|i've|i'd|me|my|we|us|our)\b/;

const CLAUSE = /[;:—–]| - |,|\b(?:but|however|although|though|and|so|then)\b/;
const NOT_NEEDED = [
	/\b(?:don't|doesn't|do not|does not|no longer|without) (?:need|needs|needing|require|requires|requiring|waiting)\b/,
	/^(?:\s*(?:no|nothing))\b[^.?!]{0,40}\b(?:needed|required|pending|blocking|blocked)\b/,
];
const PAST_WORK =
	/^\s*(?:i(?:'ve| have)? )?(?:also )?(?:fixed|added|removed|renamed|implemented|updated|refactored|handled|wrote|created|resolved)\b/;
const PAST_STATE =
	/\b(?:was|were|had been) (?:[\p{L}]+ )?(?:blocked|waiting|blocking|missing|required|pending|held|stuck)\b|^\s*(?:i|we|it) (?:needed|had to|waited)\b/u;
const MEANWHILE = /^\s*while (?:waiting|i waited)\b/;
const STILL_OPEN = /\b(?:pending|until|awaiting|waiting|before|once|unless)\b/;
const ADDRESSES_USER = /\b(?:you|your|yours|please)\b/;

/** Whether a statement could still be asking, blocking or waiting. */
function mayAsk(sentence: string): boolean {
	// An offer that holds the step back is not optional.
	if (OPTIONAL_REMARK.some((r) => r.test(sentence))) {
		return GATE.test(sentence);
	}
	if (PRODUCT.test(sentence) && !SPEAKER.test(sentence)) return false;
	return sentence.split(CLAUSE).some((clause) => {
		if (!CONCERN.test(clause)) return false;
		if (MEANWHILE.test(clause)) return false;
		if (NOT_NEEDED.some((r) => r.test(clause.trim()))) return false;
		const toUser = ADDRESSES_USER.test(clause);
		if (!toUser && PAST_STATE.test(clause)) return false;
		return toUser || !PAST_WORK.test(clause) || STILL_OPEN.test(clause);
	});
}

const PERMISSION =
	/^(?:should i|shall i|shall we|can i|may i|ok(?:ay)? (?:to|if i)|is (?:that|this|it) (?:ok|okay|fine|alright)|(?:does )?(?:that|this) (?:sound|work)|sounds? good|ready (?:for me )?to (?:proceed|continue))\b/;
const GO_AHEAD =
	/\b(?:want|like) me to (?:proceed|continue|go ahead|start|do (?:that|this|it))\b/;
// Statements that hold the next step for the user's word.
const HELD =
	/\band i(?:'ll| will) (?:start|proceed|continue|implement|merge|push|commit|begin|apply)\b|\byour call\b/;
const OFFER =
	/\b(?:want|like) me to\b|\bwould it help\b|\b(?:would you like|do you want) (?:to (?:commit|review|see|push|open|merge|try|run|check|look)\b|(?:a|an) (?:quick |short |brief )?(?:summary|walkthrough|overview|diff|pr|pull request|commit|changelog|report|explanation|rundown)\b)|^what(?:'s| is) next\b|^what (?:would you like|do you want|(?:else )?(?:should|can) (?:i|we))\b[^?]{0,40}\bnext\b|\banything else\b|^(?:do you have )?any (?:other )?questions\b/;
// Could be a courtesy or a real decision.
const UNCLEAR = /\b(?:would you like|do you want) (?:to|a|an|some)\b/;
const ADDRESSED =
	/\b(?:do|does|would|did|are|can|could|will|have|were|should) you\b|\byou(?:'d)? (?:want|prefer|like|need)\b|\b(?:should|shall|do|can) we\b/;
const CHOICE =
	/^which\b|^(?:what|where|how|who|when)\b.*\b(?:should|shall|to use)\b|\bor\b/;
const OPENER = /^(?:(?:and|so|also|but|or|now|then|question)[,:]? )+/;

type Ask = "required" | "permission" | "offer" | "open" | "rhetorical";

function askOf(sentence: string, answered: boolean): Ask {
	const whole = sentence.replace(OPENER, "");
	const cut = Math.max(
		...[",", ";", ":", "—"].map((c) => whole.lastIndexOf(c)),
	);
	const tail = whole
		.slice(cut + 1)
		.trim()
		.replace(OPENER, "");
	const either = (r: RegExp) => r.test(whole) || r.test(tail);
	const choice = /\bor\b/.test(whole);
	if (either(GO_AHEAD)) return "permission";
	if (either(OFFER)) {
		// "anything else, or is that all?" offers no alternative to decide on.
		return !choice || /\banything else\b/.test(whole) ? "offer" : "permission";
	}
	if (either(PERMISSION)) return "permission";
	if (either(UNCLEAR) && !choice) return "permission";
	if (either(ADDRESSED)) return "required";
	if (either(CHOICE)) return answered ? "open" : "required";
	return answered ? "rhetorical" : "open";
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

const UNFINISHED = [
	/\b(?:tests?|checks?|builds?|suite|lint|typecheck|ci)\b[^.?!,]{0,40}\b(?:fails?|failing|is red|are red|broken)\b/,
	/\bstill (?:fail|fails|failing|broken|missing|need|needs|needed|pending|open|unfinished|to be|have to|has to)\b/,
	/(?:\bnot|n't)(?: yet)?(?: been)? (?:run|ran|tested|verified|done|finish|finished|complete|completed|implement|implemented|ready|fixed|working|passing)\b/,
	/\b(?:couldn't|could not|can't|cannot|unable to|failed to|wasn't able|was not able)\b/,
	/\b(?:i'll|i will|i'm going to|i am going to|let me)(?: now| next| then)? (?:continue|run|fix|start|check|look|verify|add|update|implement|investigate|write|finish|commit|push)\b/,
	/\b(?:next,? i|now running|in progress|(?:almost|nearly|partially|half) (?:done|finished|complete))\b/,
];

// An example of a question, not one being put to the user.
const EXAMPLE =
	/(?:^|[:;—] ?)(?:for example|for instance|eg)\b|\b(?:asks|says|prompts|reads|shows):/;

const OPTIONAL =
	/^(?:if\b|(?:please )?let me know\b|(?:happy|glad) to\b|i can\b.*\bif you\b)/;

/**
 * What a finished turn's reply asks of the user. A wrong `ready` hides a
 * question and a wrong `waiting` nags, so anything doubtful is `unknown`.
 */
export function classifyReply(text: string): Verdict {
	const blocks = blocksOf(text.normalize("NFC").replace(/\r/g, ""));
	if (!blocks) return unknown("intent.open-fence");

	const paragraphs: Sentence[][] = [];
	let english = false;
	for (const [i, block] of blocks.entries()) {
		const sentences = sentencesOf(block, i === blocks.length - 1);
		const found = wordsOf(sentences.map((s) => s.text).join(" "));
		// Checked per block: one foreign question can end a long English reply.
		if (looksForeign(found)) return unknown("intent.language");
		english ||= found.some((word) => ENGLISH.has(word));
		if (!sentences.length) continue;
		// A loose list belongs to the paragraph that introduces it.
		const previous = paragraphs.at(-1);
		if (previous && /^(?:[ \t]|[-*+] |\d{1,3}[.)] )/.test(block[0] ?? "")) {
			for (const sentence of sentences) previous.push(sentence);
		} else {
			paragraphs.push(sentences);
		}
	}
	if (!english) return unknown("intent.language");

	const all = paragraphs.flat();
	const statements = all.filter((s) => !s.question);
	if (statements.some((s) => isRequest(s.text))) {
		return waiting("intent.request");
	}

	const asks = new Set<Ask>();
	let askedEarlier = false;
	for (const [i, paragraph] of paragraphs.entries()) {
		const closing = i >= paragraphs.length - 2;
		let answered = false;
		for (let j = paragraph.length - 1; j >= 0; j--) {
			const sentence = paragraph[j] as Sentence;
			if (!sentence.question) {
				if (!sentence.list && !OPTIONAL.test(sentence.text)) answered = true;
				continue;
			}
			const before = paragraph[j - 1]?.text ?? "";
			if (
				EXAMPLE.test(sentence.text) ||
				/\b(?:asks|for example):$/.test(before)
			) {
				continue;
			}
			let ask = askOf(sentence.text, answered || sentence.intro);
			// "What changed?" titles a section; "Keep the flag?" may not.
			if (sentence.intro && !/^(?:what|why|how)\b/.test(sentence.text)) {
				if (ask === "rhetorical") ask = "open";
			}
			if (closing) asks.add(ask);
			// Too far up to nag about, but it may still be unanswered.
			else if (ask !== "offer" && ask !== "rhetorical") askedEarlier = true;
		}
	}
	// "Let me know if you want me to proceed" asks as much as a question does.
	if (statements.some((s) => GO_AHEAD.test(s.text) || HELD.test(s.text))) {
		asks.add("permission");
	}

	const completed = statements.some((s) => isCompletion(s.text));
	const unfinished = statements.some(
		(s) => !OPTIONAL.test(s.text) && UNFINISHED.some((r) => r.test(s.text)),
	);
	if (asks.has("required")) return waiting("intent.question");
	if (asks.has("permission")) {
		return completed
			? unknown("intent.permission")
			: waiting("intent.permission");
	}
	if (asks.has("open")) return unknown("intent.open-question");
	if (unfinished) return unknown("intent.unfinished");
	if (!completed) return unknown("intent.no-completion");
	// A completion is not enough: nothing else may look like it still asks.
	if (askedEarlier || statements.some((s) => mayAsk(s.text))) {
		return unknown("intent.may-ask");
	}
	return ready(asks.has("offer") ? "intent.offer" : "intent.completion");
}
