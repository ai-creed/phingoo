// services/attention/detector/screen-frame.ts
function frameFromBuffer(buffer, size, extra) {
  const lines = [];
  for (let i = 0; i < size.rows; i++) {
    lines.push(buffer.getLine(buffer.baseY + i)?.translateToString(true) ?? "");
  }
  return {
    cols: size.cols,
    rows: size.rows,
    lines,
    cursorRow: buffer.cursorY,
    cursorCol: buffer.cursorX,
    altScreen: extra?.altScreen ?? buffer.type === "alternate",
    title: extra?.title ?? null
  };
}
function frameFromText(text, size) {
  const raw = text.replace(/\r\n/g, "\n").split("\n");
  const rows = size?.rows ?? raw.length;
  const lines = raw.slice(-rows).map((l) => l.replace(/\s+$/, ""));
  while (lines.length < rows) lines.push("");
  let cursorRow = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i] !== "") {
      cursorRow = i;
      break;
    }
  }
  return {
    cols: size?.cols ?? Math.max(80, ...lines.map((l) => l.length)),
    rows,
    lines,
    cursorRow,
    cursorCol: lines[cursorRow]?.length ?? 0,
    altScreen: false,
    title: null
  };
}
function lastContentRow(frame) {
  for (let i = frame.lines.length - 1; i >= 0; i--) {
    if (frame.lines[i].trim() !== "") return i;
  }
  return -1;
}
function bottomLines(frame, count) {
  const end = lastContentRow(frame);
  if (end < 0) return [];
  return frame.lines.slice(Math.max(0, end - count + 1), end + 1);
}

// services/attention/detector/detector.ts
var SIGNAL_STATE = {
  "session-start": null,
  "turn-start": "working",
  "tool-start": "working",
  "tool-end": "working",
  "needs-input": "waiting",
  "turn-end": "done",
  error: "failed",
  "session-end": null
};
var AgentStateDetector = class {
  constructor(adapter, startedAt = 0) {
    this.adapter = adapter;
    this.verdict = {
      state: "unknown",
      since: startedAt,
      source: "none",
      rule: "none",
      detail: null
    };
  }
  screenCandidate = null;
  screen = null;
  signal = null;
  lifecycle = null;
  verdict;
  pushFrame(frame, at) {
    const reading2 = this.adapter.readScreen(frame);
    const c = this.screenCandidate;
    if (!c || c.state !== reading2.state) {
      this.screenCandidate = { ...reading2, firstSeenAt: at };
    } else {
      this.screenCandidate = { ...reading2, firstSeenAt: c.firstSeenAt };
    }
    return this.poll(at);
  }
  pushSignal(signal) {
    const state = SIGNAL_STATE[signal.kind];
    if (state !== null) {
      if (!this.signal || this.signal.state !== state) {
        this.signal = {
          state,
          at: signal.at,
          source: signal.source,
          rule: `${signal.source}.${signal.kind}`,
          detail: signal.detail
        };
      } else if (signal.detail) {
        this.signal = { ...this.signal, detail: signal.detail };
      }
    }
    return this.poll(signal.at);
  }
  pushExit(exitCode, at) {
    this.lifecycle = {
      state: exitCode === null || exitCode === 0 ? "done" : "failed",
      at,
      source: "lifecycle",
      rule: exitCode ? "lifecycle.exit-nonzero" : "lifecycle.exit",
      detail: exitCode ? `exited with code ${exitCode}` : null
    };
    return this.poll(at);
  }
  /** Advance time (settle timers) and return the current verdict. */
  poll(at) {
    const c = this.screenCandidate;
    if (c && c.state !== "unknown" && c.state !== this.screen?.state) {
      if (at - c.firstSeenAt >= this.adapter.settle[c.state]) {
        this.screen = {
          state: c.state,
          at: c.firstSeenAt,
          source: "screen",
          rule: c.rule,
          detail: c.detail
        };
      }
    } else if (c && this.screen && c.state === this.screen.state) {
      this.screen = { ...this.screen, rule: c.rule, detail: c.detail };
    }
    let best = this.lifecycle;
    if (!best) {
      for (const e of [this.signal, this.screen]) {
        if (e && (!best || e.at > best.at)) best = e;
      }
    }
    if (best && best.state !== this.verdict.state) {
      this.verdict = {
        state: best.state,
        since: best.at,
        source: best.source,
        rule: best.rule,
        detail: best.detail
      };
    } else if (best) {
      this.verdict = {
        ...this.verdict,
        source: best.source,
        rule: best.rule,
        detail: best.detail ?? this.verdict.detail
      };
    }
    return this.verdict;
  }
  current() {
    return this.verdict;
  }
  /**
   * Earliest future time at which `poll` could change the verdict with no
   * new input (a screen reading finishing its settle time), or null.
   */
  nextDeadline() {
    const c = this.screenCandidate;
    if (!c || c.state === "unknown" || c.state === this.screen?.state) {
      return null;
    }
    return c.firstSeenAt + this.adapter.settle[c.state];
  }
};

// services/attention/detector/adapters/shared.ts
var DEFAULT_SETTLE = {
  working: 0,
  waiting: 250,
  done: 900,
  failed: 500
};
var UNKNOWN = {
  state: "unknown",
  rule: "none",
  detail: null
};
function reading(state, rule, detail = null) {
  return { state, rule, detail };
}
function findLine(lines, re) {
  for (const l of lines) if (re.test(l)) return l.trim();
  return null;
}
function unbox(line) {
  return line.replace(/^[\s│┃|╭╰╮╯─━]+|[\s│┃|╭╰╮╯─━]+$/g, "");
}

// services/attention/detector/adapters/claude.ts
var SPINNER = /\besc to interrupt\b/i;
var DIALOG_HINT = /\b(?:enter to (?:confirm|select|continue|submit)|esc to cancel|press enter to continue|tab to (?:amend|add))\b/i;
var NUMBERED_CHOICE = /^\s*[│┃]?\s*(?:[❯›>]\s*)?\d+\.\s+\S/;
var MENU_CURSOR = /^\s*[│┃]?\s*[❯›]\s+\S/;
var QUESTION = /(?:Do you want to [^?]*\?|Would you like to [^?]*\?|Trust this folder\?|Do you trust[^?]*\?|[^.!]{3,}\?)\s*$/;
var INPUT_PROMPT = /^\s*[│┃]?\s*[>❯]\s*(?:\S.*)?$/;
var RULE_LINE = /^\s*[─━╭╰╮╯]{8,}/;
var API_ERROR = /^\s*[⎿●⏺]?\s*(?:API Error\b|Credit balance is too low|Invalid API key|.*\busage limit reached\b)/i;
function readClaudeScreen(frame) {
  const tail = bottomLines(frame, 24);
  if (tail.length === 0) return UNKNOWN;
  const hasCursor = tail.some((l) => MENU_CURSOR.test(l));
  const hint = findLine(tail.slice(-4), DIALOG_HINT);
  const choices = tail.filter((l) => NUMBERED_CHOICE.test(l)).length;
  const spinner = findLine(tail.slice(-8), SPINNER);
  if (!spinner && (hasCursor && hint || hasCursor && choices >= 2)) {
    const question = [...tail].reverse().map(unbox).find((l) => QUESTION.test(l));
    return reading("waiting", "claude.dialog", question ?? null);
  }
  if (!spinner && hint && /press enter to continue/i.test(hint)) {
    return reading("waiting", "claude.press-enter", hint);
  }
  if (spinner) return reading("working", "claude.spinner");
  const boxed = tail.slice(-8);
  const hasPrompt = boxed.some((l) => INPUT_PROMPT.test(l));
  const hasRule = boxed.some((l) => RULE_LINE.test(l));
  if (hasPrompt && hasRule) {
    const err = findLine(tail, API_ERROR);
    if (err) return reading("failed", "claude.api-error", unbox(err));
    return reading("done", "claude.idle-prompt");
  }
  return UNKNOWN;
}
var claudeAdapter = {
  id: "claude",
  label: "Claude Code",
  binaries: ["claude", "claude-code"],
  titlePattern: /\bclaude\b(?!-\d)/i,
  settle: DEFAULT_SETTLE,
  readScreen: readClaudeScreen
};

// services/attention/detector/adapters/codex.ts
var STATUS_LINE = /^\s{0,2}[•◦⠀-⣿] .*\((?:\d+[hms] ?){1,3} • esc to interrupt\)(?: · .*)?$/;
var FOOTER_INTERRUPT = /(?:^|\s{2}|· )esc to interrupt\s*(?:·|$|\s{2})/;
var COMPOSER = /^› ?/;
var OPTION = /^\s{0,3}(?:[›>] )?\d+\. \S/;
var OPTION_CURSOR = /^\s{0,3}[›>] ?\d+\. \S/;
var DIALOG_HINT2 = /^\s*(?:Press enter to (?:confirm|continue)\b.*|enter(?:\/esc)? (?:confirm|continue)\b.*|.*\besc to (?:cancel|go back)\s*)$/i;
var KNOWN_BLOCKING_TITLE = /^(?:Hooks need review|Meet [A-Z][\w.-]*(?: [\w.-]+){0,3}|Sign in with ChatGPT.*|Welcome to Codex.*|Folder access|Update available.*)$/;
var QUESTION2 = /\?\s*$/;
var QUESTION_HEADER = /^\s*Question \d+\/\d+\b/;
var QUESTION_HINT = /\benter to submit (?:answer|all)\b/;
var ERROR_CELL = /^■ (?!Conversation interrupted\b|Usage: \/)\S/;
var TURN_BOUNDARY = /^(?:› |• |■ |✔ |✗ |✘ |─)/;
var BRAILLE_TITLE = /^[⠁-⣿] /;
function isBlank(line) {
  return line.trim() === "";
}
function readQuestion(lines, end) {
  if (!QUESTION_HINT.test(lines[end])) return null;
  for (let i = end - 1; i >= Math.max(0, end - 16); i--) {
    if (QUESTION_HEADER.test(lines[i])) {
      const text = lines.slice(i + 1, end).find((l) => !isBlank(l));
      return reading("waiting", "codex.question", text?.trim() ?? null);
    }
  }
  return null;
}
function readDialog(lines, end) {
  if (!DIALOG_HINT2.test(lines[end])) return null;
  let firstOption = -1;
  let hasCursor = false;
  let options = 0;
  const top = Math.max(0, end - 24);
  for (let i = end - 1; i >= top; i--) {
    const line = lines[i];
    if (OPTION.test(line)) {
      firstOption = i;
      options++;
      if (OPTION_CURSOR.test(line)) hasCursor = true;
    } else if (options > 0 && !isBlank(line) && !/^\s{3,}\S/.test(line)) {
      break;
    }
  }
  if (firstOption < 0 || !hasCursor) {
    return reading("unknown", "codex.unread-dialog");
  }
  const body = [];
  let blanks = 0;
  for (let i = firstOption - 1; i >= Math.max(0, firstOption - 16); i--) {
    const line = lines[i];
    if (isBlank(line)) {
      if (++blanks > 1 && body.length > 0) break;
      continue;
    }
    blanks = 0;
    if (/^\S/.test(line) && TURN_BOUNDARY.test(line)) break;
    body.unshift(line.trim());
  }
  const known = body.find((l) => KNOWN_BLOCKING_TITLE.test(l));
  if (known) return reading("waiting", "codex.startup-dialog", known);
  const question = body.join(" ").split(/(?<=[.?!:])\s+/).find((s) => QUESTION2.test(s));
  if (question) {
    const command = body.find((l) => /^\$ /.test(l));
    return reading(
      "waiting",
      "codex.approval",
      command ? `${question} ${command}` : question
    );
  }
  return reading("unknown", "codex.user-menu");
}
function readCodexScreen(frame) {
  const { lines } = frame;
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const dialog = readQuestion(lines, end) ?? readDialog(lines, end);
  if (dialog) return dialog;
  let composer = -1;
  for (let i = end; i >= Math.max(0, end - 14); i--) {
    if (COMPOSER.test(lines[i]) && !OPTION_CURSOR.test(lines[i])) {
      composer = i;
      break;
    }
  }
  if (composer < 0) return UNKNOWN;
  if (/^› Error loading configuration\b/.test(lines[composer])) {
    return reading("failed", "codex.config-error", lines[composer].slice(2));
  }
  for (let i = composer + 1; i <= end; i++) {
    if (FOOTER_INTERRUPT.test(lines[i])) {
      return reading("working", "codex.footer-interrupt");
    }
  }
  let above = composer - 1;
  while (above >= 0 && (isBlank(lines[above]) || /^─+$/.test(lines[above]))) {
    above--;
  }
  if (above >= 0 && STATUS_LINE.test(lines[above])) {
    return reading("working", "codex.status-line");
  }
  if (frame.title && BRAILLE_TITLE.test(frame.title)) {
    return reading("working", "codex.title-spinner");
  }
  for (let i = above; i >= Math.max(0, above - 6); i--) {
    const line = lines[i];
    if (ERROR_CELL.test(line)) {
      return reading("failed", "codex.error-cell", line.slice(2).trim());
    }
    if (isBlank(line) || TURN_BOUNDARY.test(line)) break;
  }
  return reading("done", "codex.idle-composer");
}
var codexAdapter = {
  id: "codex",
  label: "Codex",
  binaries: ["codex"],
  titlePattern: /\bcodex\b/i,
  settle: DEFAULT_SETTLE,
  readScreen: readCodexScreen
};

// services/attention/detector/adapters/gemini.ts
var STATUS_ROW = /^\s*[\u2800-\u28ff]/;
var SPINNER2 = /^\s*[\u2800-\u28ff].*\besc to cancel\b/;
var RADIO_CURSOR = /^\s*[│┃]?\s*[●›❯]\s+\d+\.\s+\S/;
var RADIO_OPTION = /^\s*[│┃]?\s*(?:[●›❯]\s+)?\d+\.\s+\S/;
var PLAIN_CURSOR = /^\s*[│┃]?\s*[›❯]\s+\S/;
var QUESTION3 = /\?\s*$/;
var QUEUED = /^\s*Queued \(press ↑ to edit\):/;
function lastIndex(lines, re, from, to) {
  for (let i = Math.min(to, lines.length - 1); i >= Math.max(0, from); i--) {
    if (re.test(lines[i])) return i;
  }
  return -1;
}
function dialogDetail(lines, cursor) {
  let topText = null;
  for (let i = cursor - 1; i >= Math.max(0, cursor - 14); i--) {
    if (/^\s*[╭┌][─━]{4,}/.test(lines[i])) break;
    if (RADIO_OPTION.test(lines[i])) continue;
    const text = unbox(lines[i]);
    if (!text) continue;
    if (QUESTION3.test(text)) return text;
    topText = text;
  }
  return topText;
}
function readGeminiFamilyScreen(frame, d) {
  const tail = bottomLines(frame, 60);
  const fromTitle = () => {
    const state = frame.title ? d.title(frame.title) : null;
    return state ? reading(state, `${d.id}.title`) : UNKNOWN;
  };
  if (tail.length === 0) return fromTitle();
  const end = tail.length - 1;
  const prompt = lastIndex(tail, d.prompt, end - d.promptDepth + 1, end);
  const spinner = prompt >= 0 ? lastIndex(tail, STATUS_ROW, prompt - d.statusReach, prompt - 1) : lastIndex(tail, SPINNER2, end - 7, end);
  const below = Math.max(prompt, spinner);
  const cursor = lastIndex(tail, RADIO_CURSOR, below + 1, end);
  if (cursor >= 0) {
    let options = 0;
    for (let i = Math.max(0, cursor - 8); i <= Math.min(end, cursor + 8); i++) {
      if (RADIO_OPTION.test(tail[i])) options++;
    }
    if (options >= 2) {
      return reading("waiting", `${d.id}.dialog`, dialogDetail(tail, cursor));
    }
  }
  if (d.plainMenuHeading && below < 0) {
    const heading = lastIndex(tail, d.plainMenuHeading, 0, end);
    if (heading >= 0 && lastIndex(tail, PLAIN_CURSOR, heading + 1, end) >= 0) {
      return reading("waiting", `${d.id}.menu`, unbox(tail[heading]));
    }
  }
  if (spinner >= 0) return reading("working", `${d.id}.spinner`);
  if (prompt >= 0 && lastIndex(tail, QUEUED, prompt - d.statusReach - 6, prompt - 1) >= 0) {
    return reading("working", `${d.id}.queued`);
  }
  if (prompt >= 0) {
    let i = prompt - 1;
    while (i >= 0 && i >= prompt - d.statusReach && d.chrome.test(tail[i])) i--;
    for (let seen = 0; i >= 0 && seen < 10; i--) {
      const line = tail[i];
      if (line.trim() === "") continue;
      if (d.errorLine.test(line)) {
        return reading(
          "failed",
          `${d.id}.api-error`,
          unbox(line).slice(0, 200)
        );
      }
      if (!d.errorTail.test(line)) break;
      seen++;
    }
    return reading("done", `${d.id}.idle-prompt`);
  }
  return fromTitle();
}
var TITLE = /^\s*(?:(◇)\s+Ready|(✦)\s+Working|(✋)\s+Action Required)\b/u;
var GEMINI_DIALECT = {
  id: "gemini",
  prompt: /^\s{0,3}[│┃]?\s?[>!*]\s{1,3}(?:\S.*)?$/,
  promptDepth: 9,
  statusReach: 6,
  errorLine: /^\s*✕\uFE0E?\s+\[?(?:API Error|Error)\b/u,
  // "ℹ This request failed. Press F12 …" and wrapped continuation lines.
  errorTail: /^\s*(?:ℹ\s|\s{2,}\S|$)/,
  // Rules, the mode line, and the status row when no turn is running.
  chrome: /^\s*(?:[─━▄▀═]{6,}.*|.*\? for shortcuts\s*|.*Shift\+Tab.*|Executing Hooks?:.*|)$/,
  plainMenuHeading: null,
  title(title) {
    const m = TITLE.exec(title);
    if (!m) return null;
    return m[1] ? "done" : m[2] ? "working" : "waiting";
  }
};
function readGeminiScreen(frame) {
  return readGeminiFamilyScreen(frame, GEMINI_DIALECT);
}
var geminiAdapter = {
  id: "gemini",
  label: "Gemini CLI",
  binaries: ["gemini"],
  titlePattern: /\bgemini\b/i,
  settle: DEFAULT_SETTLE,
  readScreen: readGeminiScreen
};

// services/attention/detector/adapters/generic.ts
var INTERRUPT_HINT = /\b(?:esc|escape|ctrl\s*\+\s*c|ctrl-c)\b(?:\s+(?:press\s+)?again)?\s+(?:to\s+)?(?:interrupt|cancel|stop)\b/i;
var ENTER_HINT = /\b(?:enter|return|↵|⏎)\b[^\n]{0,10}?\b(?:to\s+)?(?:confirm|select|continue|submit|approve)\b/i;
var KEY_BUTTONS = /\[y\]\s*(?:Approve|Yes|Allow)\b.*\[n\]\s*(?:Deny|No|Reject)\b/i;
var YES_NO_OPEN = /(?:\(y\/n\)|\[y\/n\]|\[Y\/n\]|\[y\/N\]|\(Y\)es\/\(N\)o[^\n]*\]|\[\(y\)es,\s*\(n\)o\])\s*[:?]?\s*$/;
var MENU_CURSOR2 = /^\s*[│┃|]?\s*[❯›>▶●◉→]\s+\S/;
var NUMBERED_CHOICE2 = /^\s*[│┃|]?\s*(?:[❯›>→]\s*)?\d+\.\s+\S/;
var BUTTON_ROW = /\b(?:Allow|Yes|Approve)\b.*\b(?:Deny|Reject|No)\b/;
var RULE = /^\s*[│┃]?\s*[─━╭╰╹▀]{8,}/;
var PROMPT = /^\s*[│┃]?\s*(?:[a-z][a-z-]*>|[>❯›])(?:\s.*)?$/;
function readGenericScreen(frame) {
  const tail = bottomLines(frame, 14);
  if (tail.length === 0) return UNKNOWN;
  const question = () => [...tail].reverse().map(unbox).find((l) => /\?\s*$/.test(l)) ?? null;
  const lastLine = tail[tail.length - 1];
  if (YES_NO_OPEN.test(lastLine)) {
    return reading("waiting", "generic.yes-no", unbox(lastLine));
  }
  const confirm = findLine(tail.slice(-5), ENTER_HINT);
  const choices = tail.filter((l) => NUMBERED_CHOICE2.test(l)).length;
  if (confirm && (tail.some((l) => MENU_CURSOR2.test(l)) || choices >= 2 || tail.some((l) => BUTTON_ROW.test(l)))) {
    return reading("waiting", "generic.confirm-menu", question());
  }
  if (findLine(tail.slice(-5), KEY_BUTTONS)) {
    return reading("waiting", "generic.confirm-keys", question());
  }
  if (findLine(tail.slice(-6), INTERRUPT_HINT)) {
    return reading("working", "generic.interrupt-hint");
  }
  const end = lastContentRow(frame);
  const lines = frame.lines;
  for (let i = end; i >= Math.max(1, end - 8); i--) {
    if (!PROMPT.test(lines[i])) continue;
    const ruleAbove = RULE.test(lines[i - 1]);
    if (!ruleAbove && !RULE.test(lines[i + 1] ?? "")) continue;
    let above = i - (ruleAbove ? 2 : 1);
    while (above >= 0 && lines[above].trim() === "") above--;
    if (above >= 0 && INTERRUPT_HINT.test(lines[above])) {
      return reading("working", "generic.interrupt-hint");
    }
    return reading("done", "generic.idle-prompt");
  }
  return UNKNOWN;
}
var genericAdapter = {
  id: "generic",
  label: "Agent",
  binaries: [],
  titlePattern: null,
  settle: DEFAULT_SETTLE,
  readScreen: readGenericScreen
};

// services/attention/detector/adapters/cline.ts
var APPROVE_KEYS = /\[y\]\s*Approve\b.*\[n\]\s*Deny\b/i;
var PERMISSION_TITLE = /^\s*(?:Cline needs permission|Approve tool call\?)\s*$/i;
var SPINNER3 = /\(esc to (?:cancel|interrupt)\)\s*$/i;
var RULE2 = /^\s*─{10,}/;
var INPUT = /^\s*❯(?:\s|$)/;
var FAILED_ENTRY = /^\s?(?:x|✗|!)\s+(?:Error\b|API (?:request|error)\b|Request failed\b)/i;
function readClineScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  const from = Math.max(0, end - 16);
  for (let i = end; i >= from; i--) {
    if (!APPROVE_KEYS.test(lines[i])) continue;
    const panel = lines.slice(Math.max(0, i - 12), i);
    if (!panel.some((l) => PERMISSION_TITLE.test(l))) break;
    const body = panel.map((l) => l.trim()).filter((l) => l !== "" && !PERMISSION_TITLE.test(l));
    return reading("waiting", "cline.permission", body.join(" ") || null);
  }
  let bottomRule = -1;
  let topRule = -1;
  for (let i = end; i >= from; i--) {
    if (!RULE2.test(lines[i])) continue;
    if (bottomRule < 0) bottomRule = i;
    else {
      topRule = i;
      break;
    }
  }
  if (topRule < 0 || !INPUT.test(lines[topRule + 1] ?? "")) return UNKNOWN;
  let last = topRule - 1;
  while (last >= 0 && lines[last].trim() === "") last--;
  if (last >= 0 && SPINNER3.test(lines[last])) {
    return reading("working", "cline.spinner");
  }
  if (last >= 0 && FAILED_ENTRY.test(lines[last])) {
    return reading("failed", "cline.turn-error", lines[last].trim());
  }
  return reading("done", "cline.idle-prompt");
}
var clineAdapter = {
  id: "cline",
  label: "Cline",
  binaries: ["cline"],
  titlePattern: /^Cline$/,
  settle: DEFAULT_SETTLE,
  readScreen: readClineScreen
};

// services/attention/detector/adapters/copilot.ts
var INTERRUPT = /\bctrl\+c interrupt\b/i;
var DIALOG_HINT3 = /\benter to (?:select|confirm|submit)\b|\besc to cancel\b/i;
var DIALOG_CURSOR = /^\s*│\s*❯\s*(?:\d+\.\s+)?\S/;
var BOX_BOTTOM = /^\s*╰─{6,}/;
var RULE3 = /^\s*─{10,}/;
var INPUT2 = /^\s*❯(?:\s|$)/;
var QUESTION4 = /\?\s*$/;
var ENTRY = /^\s?([❯●✗◎○◉!])\s+\S/;
function readCopilotScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  if (BOX_BOTTOM.test(lines[end])) {
    const from = Math.max(0, end - 30);
    const box = lines.slice(from, end);
    const hasHint = box.slice(-4).some((l) => DIALOG_HINT3.test(l));
    const hasCursor = box.some((l) => DIALOG_CURSOR.test(l));
    if (hasHint && hasCursor) {
      const question = [...box].reverse().map(unbox).find((l) => QUESTION4.test(l));
      return reading("waiting", "copilot.dialog", question ?? null);
    }
  }
  if (INTERRUPT.test(lines[end])) {
    return reading("working", "copilot.interrupt-hint");
  }
  if (end < 3 || !RULE3.test(lines[end - 1])) return UNKNOWN;
  let top = -1;
  for (let i = end - 2; i >= Math.max(0, end - 12); i--) {
    if (RULE3.test(lines[i])) {
      top = i;
      break;
    }
  }
  if (top < 0 || !INPUT2.test(lines[top + 1] ?? "")) return UNKNOWN;
  for (let i = top - 2; i >= 0; i--) {
    const m = ENTRY.exec(lines[i]);
    if (!m) continue;
    if (m[1] === "\u2717") {
      return reading(
        "failed",
        "copilot.turn-error",
        lines[i].replace(/^\s?✗\s+/, "").trim()
      );
    }
    break;
  }
  return reading("done", "copilot.idle-prompt");
}
var copilotAdapter = {
  id: "copilot",
  label: "GitHub Copilot CLI",
  binaries: ["copilot"],
  titlePattern: /\bGitHub Copilot$/,
  settle: DEFAULT_SETTLE,
  readScreen: readCopilotScreen
};

// services/attention/detector/adapters/crush.ts
var BUSY = /\besc (?:press again to )?cancel\b/i;
var STATUS = /\b(?:tab (?:focus chat|change focus)|ctrl\+p commands|shift\+tab mode)\b/i;
var PERMISSION_TITLE2 = /│\s*Permission Required\b/;
var PERMISSION_BUTTONS = /│.*\bAllow\b\s+Allow for Session\s+Deny\b/;
var INIT_BUTTONS = /^\s*Yep!\s+Nope\s*$/;
var INIT_QUESTION = /^\s*Would you like to initialize[^?]*\?/;
var ERROR_LINE = /^\s{0,4}ERROR\s{1,3}(\S.*)$/;
var USER_LINE = /^\s?│\s\S/;
var TURN_FOOTER = /^\s*◇\s.+\bin\s+\d+(?:\.\d+)?\s*(?:ms|s|m|h)\b/;
function boxText(line) {
  const m = /│(.*?)(?:│|$)/.exec(line);
  return (m ? m[1] : line).trim();
}
function readCrushScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  const title = lines.findIndex((l) => PERMISSION_TITLE2.test(l));
  if (title >= 0 && lines.slice(title).some((l) => PERMISSION_BUTTONS.test(l))) {
    const facts = lines.slice(title + 1, title + 8).map(boxText).filter((t) => /^(?:Tool|Desc|Path|File|Command|URL)\b/.test(t));
    return reading("waiting", "crush.permission", facts.join(" \xB7 ") || null);
  }
  const init = lines.findIndex((l) => INIT_BUTTONS.test(l));
  if (init >= 0 && lines.slice(0, init).some((l) => INIT_QUESTION.test(l))) {
    return reading(
      "waiting",
      "crush.init-dialog",
      "Would you like to initialize this project?"
    );
  }
  const status = lines[end];
  if (BUSY.test(status)) return reading("working", "crush.cancel-hint");
  const statusError = ERROR_LINE.exec(status);
  if (!STATUS.test(status) && !statusError) return UNKNOWN;
  for (let i = end - 1; i >= 0; i--) {
    const chat = lines[i];
    if (USER_LINE.test(chat) || TURN_FOOTER.test(chat)) break;
    const m = ERROR_LINE.exec(chat);
    if (m) {
      const next = unbox(
        lines.slice(i + 1, i + 4).find((l) => l.trim() !== "") ?? ""
      );
      return reading(
        "failed",
        "crush.turn-error",
        `${m[1].trim()}${next ? `: ${next}` : ""}`.slice(0, 200)
      );
    }
  }
  if (statusError)
    return reading("failed", "crush.status-error", statusError[1].trim());
  return reading("done", "crush.idle-status");
}
var crushAdapter = {
  id: "crush",
  label: "Crush",
  binaries: ["crush"],
  titlePattern: /^crush\b/i,
  settle: DEFAULT_SETTLE,
  readScreen: readCrushScreen
};

// services/attention/detector/adapters/opencode.ts
var INTERRUPT2 = /\besc (?:again to )?interrupt\b/i;
var DIALOG_KEYS = /\benter (?:confirm|submit|select)\b|\bAllow once\b.*\bReject\b/i;
var DIALOG_TITLE = /^\s*┃\s*(?:△\s*)?(Permission required|.*\?)\s*$/i;
var BAR = /^\s*┃/;
var MARGIN_BAR = /^ {0,4}┃/;
var BOX_END = /^\s*╹▀{6,}/;
var FOOTER = /ctrl\+p\b|\bcommands\s*$/;
var TURN_MARK = /^\s*▣\s+\S/;
var TURN_FINISHED = /·\s*(?:\d+(?:\.\d+)?\s*(?:ms|s|m|h)\b.*|interrupted)\s*$/i;
function readFamilyScreen(id, frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  for (let i = end; i >= Math.max(0, end - 2); i--) {
    if (!BAR.test(lines[i]) || !DIALOG_KEYS.test(lines[i])) continue;
    let title = null;
    for (let j = i - 1; j >= Math.max(0, i - 30) && BAR.test(lines[j]); j--) {
      if (DIALOG_TITLE.test(lines[j]))
        title = unbox(lines[j]).replace(/^△\s*/, "");
    }
    const detail = describeDialog(lines, i) ?? title;
    return reading("waiting", `${id}.dialog`, detail);
  }
  const tail = lines.slice(Math.max(0, end - 2), end + 1);
  if (tail.some((l) => INTERRUPT2.test(l))) {
    return reading("working", `${id}.interrupt-hint`);
  }
  let box = -1;
  for (let i = end; i >= Math.max(0, end - 20); i--) {
    if (BOX_END.test(lines[i])) {
      box = i;
      break;
    }
  }
  if (box < 0 || !lines.slice(box + 1, end + 1).some((l) => FOOTER.test(l))) {
    return UNKNOWN;
  }
  const error = turnError(lines, box);
  if (error) return reading("failed", `${id}.turn-error`, error);
  return reading("done", `${id}.idle-prompt`);
}
function describeDialog(lines, hintRow) {
  const parts = [];
  for (let j = hintRow - 1; j >= Math.max(0, hintRow - 12) && BAR.test(lines[j]); j--) {
    const text = unbox(lines[j]).replace(/^[△#]\s*/, "");
    if (text) parts.unshift(text);
  }
  return parts.length ? parts.join(" \xB7 ") : null;
}
function turnError(lines, boxRow) {
  let mark = -1;
  for (let i = boxRow - 1; i >= 0; i--) {
    if (TURN_MARK.test(lines[i])) {
      mark = i;
      break;
    }
  }
  if (mark < 0 || TURN_FINISHED.test(lines[mark])) return null;
  let top = mark - 1;
  while (top >= 0 && !TURN_MARK.test(lines[top])) top--;
  const blocks = [];
  let current = null;
  let lastBarRow = -1;
  for (let i = top + 1; i < mark; i++) {
    if (MARGIN_BAR.test(lines[i])) {
      if (!current) blocks.push(current = []);
      const text = unbox(lines[i].replace(/\s{3,}┃.*$/, ""));
      if (text) current.push(text);
      lastBarRow = i;
    } else {
      current = null;
    }
  }
  if (blocks.length < 2 || lastBarRow < 0) return null;
  if (lines.slice(lastBarRow + 1, mark).some((l) => l.trim() !== ""))
    return null;
  const block = blocks[blocks.length - 1];
  if (block.length === 0 || /^[$#→←✱%]/.test(block[0])) return null;
  return block.join(" ");
}
function readOpencodeScreen(frame) {
  return readFamilyScreen("opencode", frame);
}
function readOpencodeFamilyScreen(id, frame) {
  return readFamilyScreen(id, frame);
}
var opencodeAdapter = {
  id: "opencode",
  label: "opencode",
  binaries: ["opencode"],
  titlePattern: /^(?:OpenCode\b|OC \| )/,
  settle: DEFAULT_SETTLE,
  readScreen: readOpencodeScreen
};

// services/attention/detector/adapters/kilo.ts
function readKiloScreen(frame) {
  return readOpencodeFamilyScreen("kilo", frame);
}
var kiloAdapter = {
  id: "kilo",
  label: "Kilo Code",
  binaries: ["kilo", "kilocode"],
  titlePattern: /^Kilo CLI\b|\bKilo Code\b/,
  settle: DEFAULT_SETTLE,
  readScreen: readKiloScreen
};

// services/attention/detector/adapters/more.ts
var MORE_AGENT_ADAPTERS = [
  opencodeAdapter,
  copilotAdapter,
  crushAdapter,
  clineAdapter,
  kiloAdapter
];

// services/attention/detector/adapters/qwen.ts
var TITLE2 = /^\s*(?:([◐◑◒◓])|(✳))\uFE0E?\s*Qwen\b/u;
var QWEN_DIALECT = {
  id: "qwen",
  prompt: /^\s{0,4}[│┃]?\s?[>*!]\s{1,3}(?:\S.*)?$/,
  promptDepth: 7,
  statusReach: 5,
  // "✕ [API Error: 400 …] (Press Ctrl+Y to retry)"
  errorLine: /^\s*[✕✖×]\uFE0E?\s+\[?(?:API Error|Error)\b/u,
  errorTail: /^\s*(?:ℹ\s|\s{4,}\S|[█▐░]?\s*$)/,
  chrome: /^\s*(?:[─━═]{6,}.*|[█▐░]?\s*)$/,
  plainMenuHeading: /\b(?:Connect a Provider|Select Auth(?:entication)? Method)\b/,
  title(title) {
    const m = TITLE2.exec(title);
    if (!m) return null;
    return m[1] ? "working" : "waiting";
  }
};
function readQwenScreen(frame) {
  return readGeminiFamilyScreen(frame, QWEN_DIALECT);
}
var qwenAdapter = {
  id: "qwen",
  label: "Qwen Code",
  binaries: ["qwen"],
  titlePattern: /\bqwen\b/i,
  settle: DEFAULT_SETTLE,
  readScreen: readQwenScreen
};

// services/attention/detector/adapters/index.ts
var AGENT_ADAPTERS = [
  claudeAdapter,
  codexAdapter,
  ...MORE_AGENT_ADAPTERS,
  geminiAdapter,
  qwenAdapter
];
function adapterById(id) {
  return AGENT_ADAPTERS.find((a) => a.id === id) ?? null;
}

// src/features/terminals/logic/agent-attention.ts
var WAITING_PATTERNS = [
  /\b(?:y\/n|yes\/no)\b/i,
  /\bcontinue\?/i,
  /\b(?:do you want|would you like)\b/i,
  /\b(approve|permission|authori[sz]e)\b/i,
  /\benter to (?:select|confirm|continue|submit)\b/i,
  /\besc(?:ape)? to (?:cancel|exit|go back|interrupt)\b/i
];
var FAILED_PATTERNS = [
  /\b(?:error|fatal|exception|panic):(?!\s*0\b)/i,
  /\b(?:uncaught|unhandled)\s+(?:exception|error|rejection)\b/i,
  /\bTraceback \(most recent call last\)/,
  /(?:^|\n)\s*[✗✘✕×]\s/,
  /\bfailed with exit code\b/i
];
var READY_PATTERNS = [
  /\b(done|completed|complete)\b/i,
  /\bimplementation complete\b/i,
  /\bready for review\b/i,
  /\btests? (?:pass|passed)\b/i,
  /\ball checks passed\b/i
];
function firstMatch(patterns, text) {
  for (const p of patterns) {
    if (p.test(text)) return p;
  }
  return null;
}
var MODE_FOOTER_LINE = /\(\s*shift\s*\+\s*tab to cycle\s*\)/i;
function stripModeFooter(chunk) {
  return chunk.split("\n").filter((line) => !MODE_FOOTER_LINE.test(line)).join("\n");
}
function classifyOutput(chunk, options) {
  const text = stripModeFooter(chunk).trim();
  if (text.length === 0) return null;
  const waiting = firstMatch(WAITING_PATTERNS, text);
  const failed = waiting ? null : firstMatch(FAILED_PATTERNS, text);
  const ready = waiting || failed ? null : firstMatch(READY_PATTERNS, text);
  let state;
  let matched;
  if (waiting) {
    state = "waiting";
    matched = waiting;
  } else if (failed) {
    state = "failed";
    matched = failed;
  } else if (ready) {
    state = "ready";
    matched = ready;
  } else {
    return "active";
  }
  options?.emit?.({
    type: "classifier",
    state,
    matchedPattern: matched.source,
    inputSample: chunk.slice(0, 500),
    inputPrev: ""
  });
  return state;
}
export {
  AGENT_ADAPTERS,
  AgentStateDetector,
  adapterById,
  classifyOutput,
  frameFromBuffer,
  frameFromText,
  genericAdapter
};
