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
	return fence ? null : blocks.filter((b) => b.length > 0);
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

/** A block reduced to the words the reply itself is saying. */
function proseOf(block: string[]): string {
	const text = stripInlineCode(block.join("\n"))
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

type Sentence = { text: string; question: boolean; list: boolean };

const isQuestion = (text: string) => /\?[)\]"'_]{0,3}$/.test(text);

/** Sentences of one block, with hard-wrapped lines joined back together. */
function sentencesOf(block: string[], isLast: boolean): Sentence[] {
	const lines = proseOf(block).split("\n");
	const units: { parts: string[]; list: boolean; closed: boolean }[] = [];
	for (let i = 0; i < lines.length; i++) {
		const raw = block[i]?.trim() ?? "";
		const heading = HEADING.test(raw);
		const list = LIST_ITEM.test(block[i] ?? "");
		const line = (lines[i] as string)
			.replace(LIST_ITEM, "")
			.replace(/^[ \t]*#{1,6}[ \t]+/, "")
			.trim();
		// A heading that asks introduces its own answer.
		const followed = !isLast || i < lines.length - 1;
		if (!line || (heading && followed && isQuestion(line))) continue;
		const open = units.at(-1);
		if (open && !open.closed && !list && !heading) {
			open.parts.push(line);
			open.closed = /[.?!:]$/.test(line);
		} else {
			units.push({
				parts: [line],
				list,
				closed: heading || /[.?!:]$/.test(line),
			});
		}
	}
	return units.flatMap(({ parts, list }) =>
		parts
			.join(" ")
			.split(/(?<=[.?!][)\]"'_]{0,3})[ \t]+/)
			.filter((text) => /[\p{L}_]/u.test(text))
			.map((text) => ({
				text: text.toLowerCase(),
				question: isQuestion(text),
				list,
			})),
	);
}

const REQUESTS = [
	/\b(?:let me know|tell me) (?:which|whether|where|who|what(?! you think| else)|how(?! it goes| it works)|your (?:choice|preference|decision|answer))\b/,
	/\bneeds? your (?:approval|input|decision|confirmation|answer|go-ahead|sign-off|choice|permission)\b/,
	/\bi(?: still)? need (?:your\b|you to\b|to know\b)/,
	/^i(?: still)? need (?:a|an|the|some)\b/,
	/^(?:please )?tell me (?:the|your|which|what)\b/,
	/\bi(?:'ll| will)?(?: still)? need\b[^.?!]{0,80}\b(?:before i can|to continue|to proceed|to finish|from you)\b/,
	/\b(?:i'm|i am|we're|we are)(?: still| currently| now)? (?:blocked|stuck)\b/,
	/^(?:still )?blocked(?: on| until| by|:| -| —)/,
	/\bblocked (?:on|by|until) (?:your\b|you\b)/,
	/\b(?:waiting|awaiting|wait|hold|holding|pausing)(?: for| on| until)? (?:your\b|you\b|confirmation\b|approval\b|the go-ahead\b)/,
	/\bonce you(?: have|'ve)? (?:confirm|approve|choose|decide|provide|share|send|give|pick|tell)[^.?!]{0,80}\bi(?:'ll| will| can)\b/,
	/\bi (?:can't|cannot) (?:continue|proceed|finish)\b[^.?!]{0,60}\b(?:without|until) you/,
	/\bi(?:'ll| will) [^.?!]{0,60}\b(?:once|when|after|as soon as) you (?:confirm|approve|choose|decide|say|give)\b/,
	/\bplease (?:review|check|approve|look)\b[^.?!]{0,60}\bbefore i\b/,
	/\b(?:you|your)\b[^.?!]{0,80}\bbefore i can\b/,
	/\b(?:tell me|let me know) when to (?:continue|proceed|start|go)\b/,
	/^(?:please )?(?:reply|respond) (?:with|to (?:confirm|approve))\b/,
	/^(?:please )?(?:confirm|choose|pick|say|approve)\b[^.?!]{0,60}\band i(?:'ll| will)\b/,
];
const PLEASE =
	/\bplease (?:provide|share|send|confirm|choose|pick|select|specify|tell me|paste|give me|decide|approve|clarify|answer|advise)\b/;
const NEEDS_NOTHING =
	/(?:\bno\b|\bnot\b|n't\b|\bnever\b|\bwithout\b)[^,;]{0,20}\bneed/;

function isRequest(sentence: string): boolean {
	if (NEEDS_NOTHING.test(sentence)) return false;
	return (
		REQUESTS.some((r) => r.test(sentence)) ||
		(PLEASE.test(sentence) && !sentence.startsWith("if "))
	);
}

const PERMISSION =
	/^(?:should i|shall i|shall we|can i|may i|ok(?:ay)? (?:to|if i)|is (?:that|this|it) (?:ok|okay|fine|alright)|(?:does )?(?:that|this) (?:sound|work)|sounds? good|ready (?:for me )?to (?:proceed|continue))\b/;
const GO_AHEAD =
	/\b(?:want|like) me to (?:proceed|continue|go ahead|start|do (?:that|this|it))\b/;
// Statements that hold the next step for the user's word.
const HELD =
	/\band i(?:'ll| will) (?:start|proceed|continue|implement|merge|push|commit|begin|apply)\b|\byour call\b/;
const OFFER =
	/\b(?:want|like) me to\b|\bwould it help\b|^(?:is there )?anything else\b|^(?:do you have )?any (?:other )?questions\b/;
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
	if (either(GO_AHEAD) || either(PERMISSION)) return "permission";
	if (either(OFFER) && !/\bor\b/.test(whole)) return "offer";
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
	for (const paragraph of paragraphs.slice(-2)) {
		let answered = false;
		for (let i = paragraph.length - 1; i >= 0; i--) {
			const { text: sentence, question, list } = paragraph[i] as Sentence;
			if (question) asks.add(askOf(sentence, answered));
			else if (!list && !OPTIONAL.test(sentence)) answered = true;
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
	return ready(asks.has("offer") ? "intent.offer" : "intent.completion");
}
