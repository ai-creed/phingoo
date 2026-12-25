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

// services/attention/detector/adapters/generic.ts
var INTERRUPT_HINT = /\b(?:esc|escape|ctrl\s*\+\s*c|ctrl-c)\b[^\n]{0,12}\bto (?:interrupt|cancel|stop)\b/i;
var CONFIRM_HINT = /\b(?:enter|return|↵|⏎)\b[^\n]{0,10}\bto (?:confirm|select|continue|submit|approve)\b|\(y\/n\)|\[y\/n\]|\[Y\/n\]|\[y\/N\]/i;
var MENU_CURSOR2 = /^\s*[│┃|]?\s*[❯›>▶●◉]\s+\S/;
function readGenericScreen(frame) {
  const tail = bottomLines(frame, 14);
  if (tail.length === 0) return UNKNOWN;
  const confirm = findLine(tail, CONFIRM_HINT);
  if (confirm && (tail.some((l) => MENU_CURSOR2.test(l)) || /y\/n/i.test(confirm))) {
    const question = [...tail].reverse().map(unbox).find((l) => /\?\s*$/.test(l));
    return reading("waiting", "generic.confirm-menu", question ?? null);
  }
  if (findLine(tail.slice(-6), INTERRUPT_HINT)) {
    return reading("working", "generic.interrupt-hint");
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

// services/attention/detector/adapters/index.ts
var AGENT_ADAPTERS = [claudeAdapter];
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
