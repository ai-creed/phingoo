// Try-it page. `detector.js` is the app's own pure detector, built from
// services/attention/detector by scripts/attention-bench/build-page.ts.
import {
	AGENT_ADAPTERS,
	AgentStateDetector,
	adapterById,
	classifyOutput,
	frameFromBuffer,
	frameFromText,
	genericAdapter,
} from "./detector.js";

const $ = (id) => document.getElementById(id);
const COLORS = {
	working: "#5b9bf5",
	waiting: "#f2b632",
	done: "#4cc38a",
	failed: "#f0736a",
	unknown: "#3a4350",
};
const WORDS = {
	working: "working",
	waiting: "waiting on you",
	done: "done",
	failed: "failed",
	unknown: "unknown",
};
const LEGACY = { active: "working", ready: "done", waiting: "waiting", failed: "failed" };

function lamp(el, state) {
	el.className = `state s-${state}`;
	el.innerHTML = `<i></i>${WORDS[state]}`;
}
const esc = (s) =>
	String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const pct = (x, d = 2) => (x == null ? "–" : `${(x * 100).toFixed(d)}%`);
const num = (x, d = 1) => (x == null ? "–" : Number(x).toFixed(d));

// ---------- results ----------
function tile(k, v, t, cls) {
	return `<div class="tile ${cls}"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span><span class="t">${esc(t)}</span></div>`;
}

function renderTiles(data) {
	const h = data.headline;
	const tiles = [];
	if (!h) {
		tiles.push(tile("State agreement", "–", "target 99.9% of agent-seconds", "none"));
	} else {
		tiles.push(
			tile("State agreement", pct(h.agreement), "target 99.9% of agent-seconds", h.agreement >= 0.999 ? "hit" : "miss"),
			tile(
				"False “needs you”",
				h.falseWaiting === 0 ? "0 seen" : `${num(h.falsePer1000h)} / 1,000 h`,
				`target ≤ 1 per 1,000 h · ${num(h.hours, 1)} h measured, 3,000 h needed to show it`,
				h.hours >= 3000 && h.falsePer1000h <= 1 ? "hit" : "miss",
			),
			tile("Missed waiting", pct(h.missed, 1), "target ≤ 0.5%", h.missed <= 0.005 ? "hit" : "miss"),
			tile("Time to notice, p95", h.p95 == null ? "–" : `${num(h.p95, 2)} s`, "target under 2 s", h.p95 != null && h.p95 < 2 ? "hit" : "miss"),
		);
	}
	tiles.push(tile("Tokens spent on status", "0", "the agent is never asked to report", "hit"));
	tiles.push(
		tile(
			"Recorded sessions",
			String(data.totals.sessions),
			`target 5,000+ across 20 CLIs · ${data.totals.clis} CLIs so far`,
			data.totals.sessions >= 5000 && data.totals.clis >= 20 ? "hit" : "miss",
		),
	);
	$("tiles").innerHTML = tiles.join("");
	$("tiles-note").textContent = data.headlineNote;
	$("stamp").textContent = `Results updated ${data.updatedAt} · branch ${data.branch}`;
}

let scoreView = null;
function renderScore(data) {
	const views = data.views;
	if (!scoreView) scoreView = views[0]?.id;
	$("score-tabs").innerHTML = views
		.map((v) => `<button type="button" data-v="${esc(v.id)}" class="${v.id === scoreView ? "on" : ""}">${esc(v.label)}</button>`)
		.join("");
	for (const b of $("score-tabs").querySelectorAll("button")) {
		b.onclick = () => {
			scoreView = b.dataset.v;
			renderScore(data);
		};
	}
	const view = views.find((v) => v.id === scoreView);
	if (!view) {
		$("score").innerHTML = "";
		$("score-note").textContent = "No results yet.";
		return;
	}
	const cls = (ok) => (ok == null ? "dim" : ok ? "good" : "warn");
	const rows = view.rows
		.map(
			(r) => `<tr>
<td>${esc(r.label)}</td>
<td class="dim">${esc(r.versions)}</td>
<td class="r">${r.sessions}</td>
<td class="r">${num(r.hours, 2)}</td>
<td class="r ${cls(r.agreement == null ? null : r.agreement >= 0.999)}">${pct(r.agreement)}</td>
<td class="r dim">${pct(r.agreementGrace)}</td>
<td class="r ${cls(r.falseWaiting == null ? null : r.falseWaiting === 0)}">${r.falseWaiting ?? "–"}</td>
<td class="r ${cls(r.missed == null ? null : r.missed <= 0.005)}">${pct(r.missed, 1)}</td>
<td class="r ${cls(r.p95 == null ? null : r.p95 < 2)}">${r.p95 == null ? "–" : `${num(r.p95, 2)} s`}</td>
<td class="r dim">${pct(r.oldAgreement)}</td>
<td class="r dim">${r.oldFalseWaiting ?? "–"}</td>
</tr>`,
		)
		.join("");
	$("score").innerHTML = `<tr><th>Agent CLI</th><th>Versions</th><th class="r">Sessions</th><th class="r">Hours</th><th class="r">Right</th><th class="r">Right, 2 s grace</th><th class="r">False needs-you</th><th class="r">Missed waiting</th><th class="r">Notice p95</th><th class="r">Old: right</th><th class="r">Old: false needs-you</th></tr>${rows}`;
	$("score-note").textContent = view.note;
}

function renderLists(data) {
	$("needs").innerHTML = data.needs
		.map((n) => `<div class="need"><h3>${esc(n.title)}</h3><p>${n.html}</p></div>`)
		.join("");
	$("built").innerHTML = data.built
		.map((b) => `<li class="${b.state === "done" ? "done" : b.state === "open" ? "open" : ""}">${b.html}</li>`)
		.join("");
}

// ---------- replay ----------
let term = null;
let session = null;
let detector = null;
let playing = false;
let speed = 4;
let vt = 0; // virtual ms
let idx = 0;
let lastWall = 0;
let oldState = "unknown";
let oldWhy = "";
let spans = { truth: [], neu: [], old: [] };
let dirty = false;

function truthAt(tSec) {
	if (!session) return "unknown";
	for (const l of session.labels) if (tSec >= l.t0 && tSec < l.t1) return l.state;
	return "unknown";
}
function pushSpan(row, state, t) {
	const a = spans[row];
	const last = a[a.length - 1];
	if (last && last.state === state) last.t1 = t;
	else a.push({ state, t0: last ? last.t1 : 0, t1: t });
}
function drawStrip() {
	const c = $("strip");
	const g = c.getContext("2d");
	g.clearRect(0, 0, c.width, c.height);
	if (!session) return;
	const total = session.meta.durationSec * 1000;
	const rowH = c.height / 3;
	["truth", "neu", "old"].forEach((row, i) => {
		for (const s of spans[row]) {
			g.fillStyle = COLORS[s.state];
			const x = (s.t0 / total) * c.width;
			g.fillRect(x, i * rowH + 3, Math.max(1, ((s.t1 - s.t0) / total) * c.width), rowH - 6);
		}
	});
	g.fillStyle = "#eceef1";
	g.fillRect((vt / total) * c.width, 0, 1, c.height);
}

function sample() {
	if (!session || !term) return;
	const frame = frameFromBuffer(term.buffer.active, { cols: term.cols, rows: term.rows });
	const v = detector.pushFrame(frame, vt);
	show(v);
}
function show(v) {
	const t = truthAt(vt / 1000);
	lamp($("l-truth"), t);
	lamp($("l-new"), v.state);
	$("w-new").textContent = v.state === "unknown" ? " " : `${v.rule}${v.detail ? ` · “${v.detail}”` : ""}`;
	lamp($("l-old"), oldState);
	$("w-old").textContent = oldWhy || " ";
	$("clock").textContent = `${(vt / 1000).toFixed(1)} s / ${session.meta.durationSec.toFixed(0)} s`;
	pushSpan("truth", t, vt);
	pushSpan("neu", v.state, vt);
	pushSpan("old", oldState, vt);
	drawStrip();
}

function step(now) {
	if (!playing || !session) return;
	const dt = Math.min(100, now - lastWall);
	lastWall = now;
	vt += dt * speed;
	const cast = session.cast;
	let wrote = false;
	while (idx < cast.length && cast[idx][0] * 1000 <= vt) {
		const [, type, payload] = cast[idx++];
		if (type === "o") {
			term.write(payload);
			wrote = true;
			const c = classifyOutput(payload);
			if (c !== null) {
				oldState = LEGACY[c] ?? "unknown";
				oldWhy = c === "active" ? "no pattern matched" : `a “${c}” pattern matched this chunk`;
			}
		} else if (type === "r") {
			const [c, r] = payload.split("x").map(Number);
			term.resize(c, r);
		}
	}
	if (wrote) dirty = true;
	if (dirty) {
		dirty = false;
		term.write("", sample);
	} else {
		show(detector.poll(vt));
	}
	if (vt >= session.meta.durationSec * 1000 && idx >= cast.length) {
		playing = false;
		$("play").textContent = "Play";
		return;
	}
	requestAnimationFrame(step);
}

function reset() {
	if (!session) return;
	playing = false;
	$("play").textContent = "Play";
	vt = 0;
	idx = 0;
	oldState = "unknown";
	oldWhy = "";
	spans = { truth: [], neu: [], old: [] };
	term?.dispose();
	$("term").innerHTML = "";
	term = new window.Terminal({
		cols: session.meta.cols,
		rows: session.meta.rows,
		fontFamily: '"JetBrains Mono", "DejaVu Sans Mono", monospace',
		fontSize: 12,
		disableStdin: true,
		allowProposedApi: true,
		theme: { background: "#000000" },
	});
	term.open($("term"));
	detector = new AgentStateDetector(adapterById(session.meta.cli) ?? genericAdapter, 0);
	$("sess-title").textContent = `${session.meta.cli} ${session.meta.cliVersion} · ${session.meta.scenario} · ${session.meta.tierLabel}`;
	show(detector.current());
}
function toggle() {
	if (!session) return;
	if (vt >= session.meta.durationSec * 1000) reset();
	playing = !playing;
	$("play").textContent = playing ? "Pause" : "Play";
	if (playing) {
		lastWall = performance.now();
		requestAnimationFrame(step);
	}
}
async function load(file) {
	playing = false;
	const res = await fetch(file);
	session = await res.json();
	reset();
}

// ---------- paste ----------
const SAMPLE_SCREEN = [
	"⏺ Bash(node a.js)",
	"",
	"────────────────────────────────────────────────────────",
	" Bash command",
	"",
	"   node a.js",
	"   Run the script",
	"",
	" Do you want to proceed?",
	" ❯ 1. Yes",
	"   2. Yes, and don't ask again for node commands in this folder",
	"   3. No, and tell Claude what to do differently (esc)",
	"",
	" enter to confirm · esc to cancel",
].join("\n");

function readPaste() {
	const text = $("screen").value;
	const id = $("cli").value;
	const frame = frameFromText(text);
	let r;
	let who = id;
	if (id === "auto") {
		r = { state: "unknown", rule: "none", detail: null };
		for (const a of [...AGENT_ADAPTERS, genericAdapter]) {
			const x = a.readScreen(frame);
			if (x.state !== "unknown") {
				r = x;
				who = a.id;
				break;
			}
		}
	} else {
		r = (adapterById(id) ?? genericAdapter).readScreen(frame);
	}
	lamp($("p-new"), r.state);
	$("pw-new").textContent =
		r.state === "unknown" ? "Nothing on this screen is recognized." : `${r.rule}${r.detail ? ` · “${r.detail}”` : ""}${id === "auto" ? ` · read as ${who}` : ""}`;
	const c = classifyOutput(text);
	lamp($("p-old"), c === null ? "unknown" : LEGACY[c]);
	$("pw-old").textContent = c === null ? "empty" : c === "active" ? "no pattern matched" : `a “${c}” pattern matched`;
}

// ---------- boot ----------
async function boot() {
	$("cli").innerHTML =
		`<option value="auto">Detect automatically</option>` +
		AGENT_ADAPTERS.map((a) => `<option value="${a.id}">${esc(a.label)}</option>`).join("") +
		`<option value="generic">Any other agent (generic)</option>`;
	$("screen").value = SAMPLE_SCREEN;
	$("screen").addEventListener("input", readPaste);
	$("cli").addEventListener("change", readPaste);
	readPaste();
	$("play").onclick = toggle;
	$("restart").onclick = () => {
		reset();
		toggle();
	};
	for (const b of document.querySelectorAll(".spd")) {
		b.onclick = () => {
			speed = Number(b.dataset.s);
			for (const o of document.querySelectorAll(".spd")) o.classList.toggle("on", o === b);
		};
	}
	let data;
	try {
		data = await (await fetch("data.json")).json();
	} catch {
		$("stamp").textContent = "Could not load results. Reload the page to try again.";
		return;
	}
	renderTiles(data);
	renderScore(data);
	renderLists(data);
	$("pick").innerHTML = data.samples
		.map((s) => `<option value="${esc(s.file)}">${esc(s.label)}</option>`)
		.join("");
	$("pick").onchange = () => load($("pick").value);
	if (data.samples.length) await load(data.samples[0].file);
	else $("sess-title").textContent = "No recorded sessions published yet";
}
boot();
