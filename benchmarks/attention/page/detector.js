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

// services/attention/detector/terminal-state.ts
var TERMINAL_STATE_HOLD_MS = {
  working: 150,
  waiting: 0,
  done: 400,
  failed: 0
};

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
function holdMs(state) {
  return state === "unknown" ? 0 : TERMINAL_STATE_HOLD_MS[state];
}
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
  /** A terminal state report still inside its hold time. */
  heldSignal = null;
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
    if (signal.tentative && this.verdict.state !== "unknown") {
      return this.poll(signal.at);
    }
    if (signal.source === "terminal" && state !== null) {
      if (state === this.signal?.state) {
        this.heldSignal = null;
      } else if (holdMs(state) > 0) {
        if (this.heldSignal?.state !== state) {
          this.heldSignal = {
            state,
            at: signal.at,
            source: signal.source,
            rule: `${signal.source}.${signal.kind}`,
            detail: signal.detail
          };
        }
        return this.poll(signal.at);
      } else {
        this.heldSignal = null;
      }
    }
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
    const held = this.heldSignal;
    if (held && at - held.at >= holdMs(held.state)) {
      if (this.signal?.state !== held.state) this.signal = held;
      this.heldSignal = null;
    }
    const c = this.screenCandidate;
    if (c && c.state !== "unknown" && c.state !== this.screen?.state) {
      const userMenu = c.state === "waiting" && this.adapter.waitingOnlyAfterWork === true && this.screen?.state === "done";
      if (!userMenu && at - c.firstSeenAt >= this.adapter.settle[c.state]) {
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
   * new input (a screen reading finishing its settle time, a terminal state
   * report finishing its hold time), or null.
   */
  nextDeadline() {
    const held = this.heldSignal;
    const heldAt = held ? held.at + holdMs(held.state) : null;
    const screenAt = this.screenDeadline();
    if (heldAt === null) return screenAt;
    return screenAt === null ? heldAt : Math.min(heldAt, screenAt);
  }
  screenDeadline() {
    const c = this.screenCandidate;
    if (!c || c.state === "unknown" || c.state === this.screen?.state) {
      return null;
    }
    if (c.state === "waiting" && this.adapter.waitingOnlyAfterWork === true && this.screen?.state === "done") {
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
var RULE = /^[─━▔╭╰][─━▔╮╯ ]{7,}/;
var PROMPT = /^[│┃]?\s?[❯>](?:\s|$)/;
var INTERRUPT_HINT = /\besc to interrupt\b/i;
var SPINNER = /^[·✢✳✶✻✽*∗+]\s\S[^…]{0,60}…(?:\s*\(.*)?$/u;
var BACKGROUND_WAIT = /^\S\sWaiting for \d+ background agents? to finish/u;
var SPINNER_HINTED = /^[·✢✳✶✻✽*∗+]\s\S.*\besc to interrupt\b/iu;
var DIALOG_HINT = /\b(?:esc to (?:cancel|exit|go back)|enter to (?:confirm|select|continue|submit)|press enter to (?:continue|retry)|tab to amend)\b/i;
var CURSOR_OPTION = /^\s*[❯>›]\s+\S/;
var NUMBERED_OPTION = /^\s*(?:[❯>›]\s*)?\d+\.\s+\S/;
var CURSOR_NUMBERED = /^\s*[❯>›]\s*\d+\.\s+\S/;
var QUESTION = /\?\s*$/;
var ONBOARDING = /^\s*Let's get started\.?\s*$/i;
var THEME_PICKER = /Choose the text style that looks best with your terminal/i;
var POPUP = /\bplugin recommendation\b/i;
var RESUME_HINT = /^\s*claude\b[^\n]{0,160}--resume [0-9a-f]{8}-[0-9a-f-]{27}\s*$/i;
var RUNNING_TOOL = /^\s*⎿\s+Running…\s*$/u;
var USER_MENU = [
  /^\s*Select model\s*$/i,
  /^\s*Switch between Claude models\b/i,
  /^\s*Settings\s+Status\s+Config\b/i,
  /^\s*Help\s+General\s+Commands\b/i,
  /^\s*Memory\s*$/i,
  // Tabbed panels (/config, /help, /plugin, …): a row of three or more
  // capitalised tab names. The agent's own forms have no such row.
  /^\s*[A-Z][A-Za-z]+(?:\s{2,}[A-Z][A-Za-z]+(?: [a-z]+)?){2,}\s*$/
];
var SLASH_ECHO = /^[❯>]\s\/[a-z][\w:-]*\s*$/i;
var AGENT_FORM = /\bDo you want\b|\bWould you like to proceed\b|\bType something\b|\bChat about this\b|requires approval/i;
var RULE_LINE = /^\s*[─━▔]{12,}/u;
var PENDING_TOOL = /^\s*⎿\s+Waiting…\s*$/u;
var API_ERROR = /^(?:API Error\b|There's an issue with the selected model|Credit balance is too low|Invalid API key|Not logged in\b|Please run \/login|OAuth token (?:has expired|revoked)|Claude (?:AI )?usage limit reached|You've (?:hit|reached) your (?:usage |session |weekly )?limit|Request timed out|Connection error|Unable to connect to (?:the )?(?:Anthropic|API)|Repeated (?:529|server) (?:Overloaded )?errors|Prompt is too long)/i;
var TURN_MARKER = /^\s*\S\s\S+ for \d[\dhms ]*(?:\s·.*)?$/u;
var NO_BOX = { prompt: -1, top: -1, bottom: -1 };
function findInputBox(lines, end) {
  const from = Math.max(1, end - 30);
  for (let i = end; i >= from; i--) {
    if (!PROMPT.test(lines[i]) || !RULE.test(lines[i - 1])) continue;
    for (let j = i + 1; j <= Math.min(end, i + 12); j++) {
      if (RULE.test(lines[j])) return { prompt: i, top: i - 1, bottom: j };
    }
    if (i >= end - 1) return { prompt: i, top: i - 1, bottom: -1 };
  }
  return { prompt: -1, top: -1, bottom: -1 };
}
function above(lines, row, count) {
  const out = [];
  for (let i = row - 1; i >= 0 && out.length < count; i--) {
    if (lines[i].trim() !== "") out.push(lines[i]);
  }
  return out;
}
function hasSpinner(nearest) {
  return nearest.some((l) => SPINNER.test(l) || SPINNER_HINTED.test(l));
}
function lastBlockHead(lines, top) {
  let i = top - 1;
  const skip = (l) => l.trim() === "" || /^\s{20,}\S/.test(l) || TURN_MARKER.test(l);
  while (i >= 0 && skip(lines[i])) i--;
  if (i < 0) return null;
  let head = i;
  while (head > 0 && lines[head - 1].trim() !== "") head--;
  return lines[head].replace(/^\s*[●⏺∷⎿*·]\s*/u, "").trim();
}
function readDialog(tail, cursorLine) {
  const hint = tail.slice(-3).find((l) => DIALOG_HINT.test(l)) ?? null;
  const cursor = tail.some((l) => CURSOR_OPTION.test(l));
  const numbered = tail.filter((l) => NUMBERED_OPTION.test(l)).length;
  const cursorNumbered = tail.some((l) => CURSOR_NUMBERED.test(l));
  if (hint && /press enter to (?:continue|retry)/i.test(hint) && !cursor) {
    return reading("waiting", "claude.press-enter", unbox(hint));
  }
  if (cursor && tail.some((l) => THEME_PICKER.test(l)) && tail.some((l) => ONBOARDING.test(l))) {
    return reading("waiting", "claude.dialog", "Choose the text style");
  }
  if (!(hint && cursor || cursorNumbered && numbered >= 2)) return null;
  if (cursorLine !== null && cursorLine.trim() !== "" && !CURSOR_OPTION.test(cursorLine) && !NUMBERED_OPTION.test(cursorLine) && !DIALOG_HINT.test(cursorLine)) {
    return null;
  }
  const question = [...tail].reverse().map(unbox).find((l) => QUESTION.test(l) && !NUMBERED_OPTION.test(l)) ?? null;
  return reading("waiting", "claude.dialog", question);
}
function isUserMenu(lines, cursorRow, end) {
  let from = cursorRow > 0 ? Math.min(cursorRow, end) : end;
  const floor = Math.max(0, from - 60);
  while (from > floor && !RULE_LINE.test(lines[from])) from--;
  const region = lines.slice(from, end + 1).filter((l) => l.trim() !== "");
  if (region.slice(0, 4).some((l) => USER_MENU.some((re) => re.test(l)))) {
    return true;
  }
  if (RULE_LINE.test(lines[from] ?? "") && above(lines, from, 1).some((l) => SLASH_ECHO.test(l)) && !region.some((l) => AGENT_FORM.test(l))) {
    return true;
  }
  return region.some((l) => THEME_PICKER.test(l)) && !lines.slice(floor, end + 1).some((l) => ONBOARDING.test(l));
}
function readClaudeScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  if (lines.slice(Math.max(0, end - 12), end + 1).some((l) => RESUME_HINT.test(l))) {
    return reading("unknown", "claude.exited");
  }
  const found = findInputBox(lines, end);
  const hasCursor = frame.cursorRow > 0 || frame.cursorCol > 0;
  const cursorLine = hasCursor ? lines[frame.cursorRow] ?? "" : "";
  const underBox = found.prompt >= 0 && frame.cursorRow > Math.max(found.bottom, found.prompt);
  if (underBox && /^\S/.test(cursorLine) && !CURSOR_OPTION.test(cursorLine)) {
    return reading("unknown", "claude.exited");
  }
  const box = underBox && CURSOR_OPTION.test(cursorLine) ? NO_BOX : found;
  if (box.prompt < 0) {
    const tail = lines.slice(Math.max(0, end - 29), end + 1);
    const dialog = readDialog(
      tail,
      hasCursor ? lines[frame.cursorRow] ?? "" : null
    );
    if (dialog) {
      if (tail.some((l) => POPUP.test(l))) {
        const start = Math.max(0, end - 29);
        let popupRow = start;
        for (let i = end; i >= start; i--) {
          if (POPUP.test(lines[i])) {
            popupRow = i;
            break;
          }
        }
        const behind = above(lines, popupRow, 3);
        const under = lines.slice(Math.max(popupRow, end - 2), end + 1);
        if (hasSpinner(behind) || hasSpinner(under) || behind.slice(0, 2).some((l) => RUNNING_TOOL.test(l))) {
          return reading("working", "claude.spinner-behind-popup");
        }
        if (behind.slice(0, 2).some((l) => PENDING_TOOL.test(l))) {
          return reading("waiting", "claude.permission-behind-popup");
        }
        return reading("done", "claude.popup", dialog.detail);
      }
      if (isUserMenu(lines, frame.cursorRow, end)) {
        return reading("done", "claude.user-menu");
      }
      return dialog;
    }
    if (isUserMenu(lines, 0, end)) {
      return reading("done", "claude.user-menu");
    }
    if (hasSpinner(lines.slice(Math.max(0, end - 2), end + 1))) {
      return reading("working", "claude.spinner");
    }
    return UNKNOWN;
  }
  const footer = box.bottom >= 0 ? lines.slice(box.bottom + 1, end + 1) : [];
  if (footer.some((l) => INTERRUPT_HINT.test(l))) {
    return reading("working", "claude.spinner");
  }
  const nearest = above(lines, box.top, 3);
  if (hasSpinner(nearest)) {
    return reading("working", "claude.spinner");
  }
  if (nearest.some((l) => BACKGROUND_WAIT.test(l))) {
    return reading("working", "claude.background-agent");
  }
  const head = lastBlockHead(lines, box.top);
  if (head && API_ERROR.test(head)) {
    return reading("failed", "claude.api-error", head.slice(0, 200));
  }
  return reading("done", "claude.idle-prompt");
}
var claudeAdapter = {
  id: "claude",
  label: "Claude Code",
  binaries: ["claude", "claude-code"],
  titlePattern: /\bclaude\b(?!-\d)/i,
  // Measured on the recorded corpus: while a turn runs, Claude Code's screen
  // never reads as the idle prompt except for <= 0.3 s right after a prompt
  // is submitted (before the spinner is drawn), so `done` needs far less
  // than the default 900 ms to be safe.
  settle: { ...DEFAULT_SETTLE, done: 400 },
  // An idle Claude Code cannot raise a dialog: every recorded agent
  // question follows a visible spinner. A dialog that appears straight
  // from the idle prompt is a menu the user opened (/model, /config, ...).
  waitingOnlyAfterWork: true,
  readScreen: readClaudeScreen
};

// services/attention/detector/adapters/codex.ts
var STATUS_LINE = /^\s{0,2}[•◦⠀-⣿] .*\((?:\d+[hms] ?){1,3} • esc to interrupt\)(?: · .*)?$/;
var FOOTER_INTERRUPT = /(?:^|\s{2}|· )esc to interrupt\s*(?:·|$|\s{2})/;
var STATUS_DETAIL = /^\s{2}└ \S/;
var STATUS_BULLET = /^[•◦] \S/;
var STATUS_CUT_TIMER = /\((?:\d+[hms] ?){1,3} • e[sc tointerup]*…?$/;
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
var RECONNECTING = /^[•◦] Reconnecting to server…/;
var TURN_END_CELL = /^(?:■ \S|\s{2}Worked for (?:\d+[hms] ?){1,3}(?: •|$)|─ Worked for )/;
var PROMPT_CELL = /^› [^/\s]/;
var PROMPT_CONTINUATION = /^\s{2}\S/;
function isBlank(line) {
  return line.trim() === "";
}
function promptPending(lines, above2) {
  let i = above2;
  for (let n = 0; i >= 0 && n < 8 && PROMPT_CONTINUATION.test(lines[i]); n++) {
    i--;
  }
  return i >= 0 && PROMPT_CELL.test(lines[i]);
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
function readDialog2(lines, end) {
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
  const dialog = readQuestion(lines, end) ?? readDialog2(lines, end);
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
    if (/^\s*Waiting for startup\b/.test(lines[i])) {
      return reading("working", "codex.waiting-for-startup");
    }
  }
  let above2 = composer - 1;
  while (above2 >= 0 && (isBlank(lines[above2]) || /^─+$/.test(lines[above2]))) {
    above2--;
  }
  let status = above2;
  let details = 0;
  while (status > 0 && details < 3 && STATUS_DETAIL.test(lines[status])) {
    status--;
    details++;
  }
  if (status >= 0 && RECONNECTING.test(lines[status])) {
    return reading("unknown", "codex.reconnecting");
  }
  if (status >= 0 && STATUS_LINE.test(lines[status])) {
    return reading("working", "codex.status-line");
  }
  if (status >= 0 && STATUS_BULLET.test(lines[status])) {
    const line = lines[status];
    if (STATUS_CUT_TIMER.test(line) || line.endsWith("\u2026") || line.length >= frame.cols - 1) {
      return reading("working", "codex.status-line-truncated");
    }
  }
  const turnEnded = above2 >= 0 && TURN_END_CELL.test(lines[above2]);
  if (!turnEnded && promptPending(lines, above2)) {
    return reading("working", "codex.prompt-pending");
  }
  if (!turnEnded && frame.title && BRAILLE_TITLE.test(frame.title)) {
    return reading("working", "codex.title-spinner");
  }
  for (let i = above2; i >= Math.max(0, above2 - 6); i--) {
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
  // Codex keeps its status line (or the footer hint / title spinner) up for
  // the whole turn, tool calls included: across the corpus no stretch of a
  // running turn longer than 0.12 s reads as idle, so "done" needs far
  // less than the default 900 ms to be believed.
  // "working" must survive one frame: when 0.160.0 reconnects to its
  // server it redraws from history and shows `Working (0s • esc to
  // interrupt)` for about 10 ms before the approval dialog it had open
  // comes back. Believed at once, that made an open dialog flicker.
  settle: { ...DEFAULT_SETTLE, working: 50, done: 250 },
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
  settle: { ...DEFAULT_SETTLE, done: 400 },
  readScreen: readGeminiScreen
};

// services/attention/detector/adapters/generic.ts
var INTERRUPT_HINT2 = /\b(?:esc|escape|ctrl\s*\+\s*c|ctrl-c)\b(?:\s+(?:press\s+)?again)?\s+(?:to\s+)?(?:interrupt|cancel|stop)\b/i;
var ENTER_HINT = /\b(?:enter|return|↵|⏎)\b[^\n]{0,10}?\b(?:to\s+)?(?:confirm|select|continue|submit|approve)\b/i;
var KEY_BUTTONS = /^\s*[│┃|]?\s*\[y\]\s*(?:Approve|Yes|Allow)\s+\[n\]\s*(?:Deny|No|Reject)\s*[│┃|]?\s*$/i;
var YES_NO_OPEN = /(?:\(y\/n\)|\[y\/n\]|\[Y\/n\]|\[y\/N\]|\(Y\)es\/\(N\)o[^\n]*\]|\[\(y\)es,\s*\(n\)o\])\s*[:?]?\s*$/;
var MENU_CURSOR = /^\s*[│┃|]?\s*[❯›>▶●◉→]\s+\S/;
var NUMBERED_CHOICE = /^\s*[│┃|]?\s*(?:[❯›>→]\s*)?\d+\.\s+\S/;
var BUTTON_ROW = /\b(?:Allow|Yes|Approve)\b.*\b(?:Deny|Reject|No)\b/;
var RULE2 = /^\s*[│┃]?\s*[─━╭╰╹▀]{8,}/;
var PROMPT2 = /^\s*[│┃]?\s*(?:[a-z][a-z-]*>|[>❯›])(?:\s.*)?$/;
function ruleAbove(lines, row) {
  for (let i = row - 1; i >= Math.max(0, row - 4); i--) {
    if (RULE2.test(lines[i])) return true;
    if (lines[i].trim() === "") return false;
  }
  return false;
}
var BORDER = /^[\s│┃|╭╰╮╯─━]*$/;
function hasChoices(above2) {
  if (above2.some((l) => BUTTON_ROW.test(l))) return true;
  for (let i = 0; i < above2.length; i++) {
    if (NUMBERED_CHOICE.test(above2[i]) && NUMBERED_CHOICE.test(above2[i + 1] ?? "")) {
      return true;
    }
    if (MENU_CURSOR.test(above2[i]) && [above2[i - 1], above2[i + 1]].some(
      (l) => l !== void 0 && !BORDER.test(l) && /^\s*[│┃|]?\s{2,}\S/.test(l)
    )) {
      return true;
    }
  }
  return false;
}
function readGenericScreen(frame) {
  const tail = bottomLines(frame, 14);
  if (tail.length === 0) return UNKNOWN;
  const question = () => [...tail].reverse().map(unbox).find((l) => /\?\s*$/.test(l)) ?? null;
  const lastLine = tail[tail.length - 1];
  if (YES_NO_OPEN.test(lastLine)) {
    return reading("waiting", "generic.yes-no", unbox(lastLine));
  }
  let hint = -1;
  for (let i = tail.length - 1; i >= Math.max(0, tail.length - 5); i--) {
    if (ENTER_HINT.test(tail[i])) {
      hint = i;
      break;
    }
  }
  if (hint >= 0 && hasChoices(tail.slice(Math.max(0, hint - 12), hint + 1))) {
    return reading("waiting", "generic.confirm-menu", question());
  }
  if (findLine(tail, KEY_BUTTONS)) {
    return reading("waiting", "generic.confirm-keys", question());
  }
  if (findLine(tail.slice(-6), INTERRUPT_HINT2)) {
    return reading("working", "generic.interrupt-hint");
  }
  const row = frame.cursorRow;
  const lines = frame.lines;
  if (row >= lastContentRow(frame) - 6 && PROMPT2.test(lines[row] ?? "") && (ruleAbove(lines, row) || RULE2.test(lines[row + 1] ?? ""))) {
    let above2 = row - 1;
    while (above2 >= 0 && !RULE2.test(lines[above2]) && lines[above2].trim() !== "")
      above2--;
    if (above2 >= 0 && RULE2.test(lines[above2])) above2--;
    while (above2 >= 0 && lines[above2].trim() === "") above2--;
    if (above2 >= 0 && INTERRUPT_HINT2.test(lines[above2])) {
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

// services/attention/detector/adapters/aider.ts
var CONFIRM_OPEN = /\((?:Y\)es\/\(N\)o|N\)o\/\(Y\)es)[^\n]*\[(?:Yes|No|All|Skip all)\]:\s*$/;
var SPINNER3 = /^\s*[░█▒▓]{2}\s+\S|^\s*[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s+\S/;
var PROMPT3 = /^(?:[a-z][a-z-]*(?: multi)?)?>(?: |$)/;
var RULE3 = /^─{10,}\s*$/;
var ERROR_LINE = /^(?:litellm\.\w*(?:Error|Exception)\b|[\w.]*(?:APIConnectionError|AuthenticationError|BadRequestError|RateLimitError|APIError|InternalServerError)\b)/;
function promptRule(lines, promptRow) {
  for (let i = promptRow - 1; i >= Math.max(0, promptRow - 14); i--) {
    if (RULE3.test(lines[i])) return i;
    if (lines[i].trim() === "" || /\s{2,}\S/.test(lines[i].trim())) return -1;
  }
  return -1;
}
function readAiderScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  const last = lines[end];
  if (CONFIRM_OPEN.test(last)) {
    const question = last.replace(/\s*\((?:Y\)es|N\)o).*$/, "").trim();
    const subject = end > 0 ? lines[end - 1].trim() : "";
    const about = subject && !/^WARNING:/.test(subject) ? `${question} ${subject}` : question;
    return reading("waiting", "aider.confirm", about);
  }
  if (SPINNER3.test(last)) return reading("working", "aider.spinner");
  if (PROMPT3.test(last)) {
    const rule = promptRule(lines, end);
    if (rule >= 0 && frame.cursorRow <= end) {
      for (let i = rule - 1; i >= Math.max(0, rule - 12); i--) {
        const line = lines[i].trim();
        if (line === "") continue;
        if (PROMPT3.test(lines[i]) || RULE3.test(lines[i])) break;
        if (ERROR_LINE.test(line)) {
          return reading("failed", "aider.turn-error", line);
        }
        if (/^Tokens: /.test(line)) break;
      }
      return reading("done", "aider.idle-prompt");
    }
    if (frame.cursorRow > end) return reading("working", "aider.turn-output");
    return UNKNOWN;
  }
  for (let i = end - 1; i >= 0; i--) {
    if (PROMPT3.test(lines[i]) && promptRule(lines, i) >= 0) {
      return reading("working", "aider.turn-output");
    }
  }
  return UNKNOWN;
}
var aiderAdapter = {
  id: "aider",
  label: "aider",
  binaries: ["aider"],
  titlePattern: /^aider\b/i,
  // The input prompt is only printed once a turn is over (no flicker
  // between tool calls as in a redrawing TUI), so "done" can settle fast.
  settle: { ...DEFAULT_SETTLE, done: 300 },
  readScreen: readAiderScreen
};

// services/attention/detector/adapters/amp.ts
var LOGIN_OPEN = /^Would you like to log in to Amp\?[^\n]*\]:\s*$/;
function readAmpScreen(frame) {
  const end = lastContentRow(frame);
  if (end >= 0 && LOGIN_OPEN.test(frame.lines[end])) {
    return reading(
      "waiting",
      "amp.login-prompt",
      "Would you like to log in to Amp?"
    );
  }
  return readGenericScreen(frame);
}
var ampAdapter = {
  id: "amp",
  label: "Amp",
  binaries: ["amp"],
  titlePattern: null,
  settle: DEFAULT_SETTLE,
  readScreen: readAmpScreen
};

// services/attention/detector/adapters/antigravity.ts
var MENU_TITLE = /^\s*Select login method:\s*$/;
var MENU_ITEM = /^\s*(?:>\s+|\s{2})[12]\.\s+(?:Continue with Google|Use enterprise SSO)\s*$/;
var MENU_CURSOR2 = /^\s*>\s+[12]\.\s/;
var MENU_HINT = /^\s*↑\/↓ Navigate\s+·\s+enter Select\s*$/;
var CODE_PROMPT = /\bpaste the authorization code below:\s*$/;
var CODE_HINT = /^\s*shift\+up\/down Navigate\s*$/;
var SSO_TITLE = /^\s*Workforce Identity Federation URL\s*$/;
var SSO_HINT = /^\s*enter Sign in with SSO\s+·\s+esc Back\s*$/;
var EXIT_HINT = /^\s*press ctrl\+c again to exit\s*$/;
function readAntigravityScreen(frame) {
  const tail = bottomLines(frame, 10).filter(
    (l) => l.trim() !== "" && !EXIT_HINT.test(l)
  );
  const footer = tail[tail.length - 1] ?? "";
  const above2 = tail.slice(0, -1);
  if (MENU_HINT.test(footer)) {
    const title = above2.findIndex((l) => MENU_TITLE.test(l));
    const items = title < 0 ? [] : above2.slice(title + 1);
    if (items.length === 2 && items.every((l) => MENU_ITEM.test(l)) && items.filter((l) => MENU_CURSOR2.test(l)).length === 1) {
      return reading(
        "waiting",
        "antigravity.login-menu",
        "Select login method"
      );
    }
  } else if (CODE_HINT.test(footer)) {
    if (above2.slice(-2).some((l) => CODE_PROMPT.test(l))) {
      return reading(
        "waiting",
        "antigravity.auth-code",
        "Paste the authorization code"
      );
    }
  } else if (SSO_HINT.test(footer)) {
    if (above2.slice(-2).some((l) => SSO_TITLE.test(l))) {
      return reading(
        "waiting",
        "antigravity.sso-url",
        "Workforce Identity Federation URL"
      );
    }
  }
  return readGenericScreen(frame);
}
var antigravityAdapter = {
  id: "antigravity",
  label: "Antigravity CLI",
  binaries: ["agy"],
  titlePattern: null,
  settle: DEFAULT_SETTLE,
  readScreen: readAntigravityScreen
};

// services/attention/detector/adapters/auggie.ts
var TRUST_HINT = /↑↓ navigate\s+enter select\b/;
var TRUST_QUESTION = /^\s*Do you trust this folder\?\s*$/;
var CURSOR = /^\s*→\s+\S/;
var LOGIN_ITEM = /^\s*→\s+Login to continue\s*$/;
var LOGIN_HINT = /^\s*Enter to open your browser\b/;
function readAuggieScreen(frame) {
  const tail = bottomLines(frame, 14);
  const hint = tail.findIndex((l) => TRUST_HINT.test(l));
  if (hint >= 0 && tail.length - hint <= 3 && tail.slice(0, hint).some((l) => CURSOR.test(l)) && tail.some((l) => TRUST_QUESTION.test(l))) {
    return reading(
      "waiting",
      "auggie.trust-dialog",
      "Do you trust this folder?"
    );
  }
  const last = tail.slice(-4);
  if (last.some((l) => LOGIN_HINT.test(l)) && last.some((l) => LOGIN_ITEM.test(l))) {
    return reading("waiting", "auggie.login", "Login to continue");
  }
  return readGenericScreen(frame);
}
var auggieAdapter = {
  id: "auggie",
  label: "Auggie",
  binaries: ["auggie"],
  titlePattern: null,
  settle: DEFAULT_SETTLE,
  readScreen: readAuggieScreen
};

// services/attention/detector/adapters/cline.ts
var APPROVE_KEYS = /\[y\]\s*Approve\b.*\[n\]\s*Deny\b/i;
var PERMISSION_TITLE = /^\s*(?:Cline needs permission|Approve tool call\?)\s*$/i;
var ENTRY = /^ ?([*❯\u2800-\u28ff]) +(\S.*)$/u;
var SPINNER_FRAME = /^[\u2800-\u28ff]$/u;
var RULE4 = /^\s*─{10,}/;
var INPUT = /^\s*❯(?:\s|$)/;
var FAILED_ENTRY = /^Error\b/;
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
    if (!RULE4.test(lines[i])) continue;
    if (bottomRule < 0) bottomRule = i;
    else {
      topRule = i;
      break;
    }
  }
  if (topRule < 0 || !INPUT.test(lines[topRule + 1] ?? "")) return UNKNOWN;
  for (let i = topRule - 1; i >= 0; i--) {
    const m = ENTRY.exec(lines[i]);
    if (!m) continue;
    if (SPINNER_FRAME.test(m[1])) return reading("working", "cline.spinner");
    if (m[1] === "*" && FAILED_ENTRY.test(m[2])) {
      return reading("failed", "cline.turn-error", m[2].trim());
    }
    break;
  }
  return reading("done", "cline.idle-prompt");
}
var clineAdapter = {
  id: "cline",
  label: "Cline",
  binaries: ["cline"],
  titlePattern: /^Cline$/,
  settle: { ...DEFAULT_SETTLE, done: 300 },
  readScreen: readClineScreen
};

// services/attention/detector/adapters/continue.ts
var BOX_TOP = /^\s*╭─{6,}/;
var BOX_BOTTOM = /^\s*╰─{6,}/;
var OPTION_CURSOR2 = /^\s*│\s*>\s+\S/;
var QUESTION4 = /\?\s*$/;
var SPINNER4 = /\(\s*\d+\s*[smh][^)]*\besc to interrupt\s*\)\s*$/i;
var ERROR_LINE2 = /^\s?Error: \S/;
function readContinueScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  let bottom = -1;
  for (let i = end; i >= Math.max(0, end - 2); i--) {
    if (BOX_BOTTOM.test(lines[i])) {
      bottom = i;
      break;
    }
  }
  if (bottom < 0) return UNKNOWN;
  let top = -1;
  for (let i = bottom - 1; i >= Math.max(0, bottom - 40); i--) {
    if (BOX_TOP.test(lines[i])) {
      top = i;
      break;
    }
    if (!/^\s*│/.test(lines[i])) break;
  }
  if (top < 0) return UNKNOWN;
  const box = lines.slice(top + 1, bottom).map(unbox);
  const content = box.filter((l) => l !== "");
  const question = content.find((l) => QUESTION4.test(l));
  if (question && lines.slice(top + 1, bottom).some((l) => OPTION_CURSOR2.test(l))) {
    const subject = content[0] !== question ? content[0] : null;
    return reading(
      "waiting",
      "continue.permission",
      subject ? `${subject}: ${question}` : question
    );
  }
  let last = top - 1;
  while (last >= 0 && lines[last].trim() === "") last--;
  if (last < 0) return reading("done", "continue.idle-prompt");
  if (SPINNER4.test(lines[last])) {
    return reading("working", "continue.spinner");
  }
  let first = last;
  while (first > 0 && lines[first - 1].trim() !== "") first--;
  if (ERROR_LINE2.test(lines[first])) {
    return reading(
      "failed",
      "continue.turn-error",
      lines.slice(first, last + 1).map((l) => l.trim()).join(" ")
    );
  }
  return reading("done", "continue.idle-prompt");
}
var continueAdapter = {
  id: "continue",
  label: "Continue CLI",
  binaries: ["cn"],
  titlePattern: null,
  settle: { ...DEFAULT_SETTLE, done: 300 },
  readScreen: readContinueScreen
};

// services/attention/detector/adapters/copilot.ts
var INTERRUPT = /\bctrl\+c interrupt\b/i;
var DIALOG_HINT3 = /\benter to (?:select|confirm|submit)\b|\besc to cancel\b/i;
var DIALOG_CURSOR = /^\s*│\s*❯\s*(?:\d+\.\s+)?\S/;
var BOX_BOTTOM2 = /^\s*╰─{6,}/;
var RULE5 = /^\s*─{10,}/;
var INPUT2 = /^\s*❯(?:\s|$)/;
var QUESTION5 = /\?\s*$/;
var ENTRY2 = /^\s?([❯●✗◎○◉!])\s+\S/;
function readCopilotScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  if (BOX_BOTTOM2.test(lines[end])) {
    const from = Math.max(0, end - 30);
    const box = lines.slice(from, end);
    const hasHint = box.slice(-4).some((l) => DIALOG_HINT3.test(l));
    const hasCursor = box.some((l) => DIALOG_CURSOR.test(l));
    if (hasHint && hasCursor) {
      const question = [...box].reverse().map(unbox).find((l) => QUESTION5.test(l));
      return reading("waiting", "copilot.dialog", question ?? null);
    }
  }
  if (INTERRUPT.test(lines[end])) {
    return reading("working", "copilot.interrupt-hint");
  }
  if (end < 3 || !RULE5.test(lines[end - 1])) return UNKNOWN;
  let top = -1;
  for (let i = end - 2; i >= Math.max(0, end - 12); i--) {
    if (RULE5.test(lines[i])) {
      top = i;
      break;
    }
  }
  if (top < 0 || !INPUT2.test(lines[top + 1] ?? "")) return UNKNOWN;
  for (let i = top - 2; i >= 0; i--) {
    const m = ENTRY2.exec(lines[i]);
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
  settle: { ...DEFAULT_SETTLE, done: 300 },
  readScreen: readCopilotScreen
};

// services/attention/detector/adapters/crush.ts
var BUSY = /\besc (?:press again to )?cancel\b/i;
var STATUS = /\b(?:tab (?:focus chat|change focus)|ctrl\+p commands|shift\+tab mode)\b/i;
var PERMISSION_TITLE2 = /│\s*Permission Required\b/;
var PERMISSION_BUTTONS = /│.*\bAllow\b\s+Allow for Session\s+Deny\b/;
var INIT_BUTTONS = /^\s*Yep!\s+Nope\s*$/;
var INIT_QUESTION = /^\s*Would you like to initialize[^?]*\?/;
var ERROR_LINE3 = /^\s{0,4}ERROR\s{1,3}(\S.*)$/;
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
  const statusError = ERROR_LINE3.exec(status);
  if (!STATUS.test(status) && !statusError) return UNKNOWN;
  for (let i = end - 1; i >= 0; i--) {
    const chat = lines[i];
    if (USER_LINE.test(chat) || TURN_FOOTER.test(chat)) break;
    const m = ERROR_LINE3.exec(chat);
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
  settle: { ...DEFAULT_SETTLE, done: 300 },
  readScreen: readCrushScreen
};

// services/attention/detector/adapters/cursor.ts
var SPLASH_PROMPT = /^\s*Press any key to log in\.\.\.\s*$/;
var SPLASH_VERSION = /^\s*v\d{4}\.\d{1,2}\.\d{1,2}(?:-[0-9a-z.]+)?\s*$/;
var SPLASH_NAME = /^\s*Cursor Agent\s*$/;
var LINK_INTRO = /^\s*If your browser didn't open, click this link to log in:\s*$/;
var LINK_QR = /^\s*Press q to show a QR code to log in from another device\s*$/;
var SIGNING_IN = /^\s*Signing in\s*$/;
var FAILED_MARK = /^\s*✗ Login failed\s*$/;
var FAILED_TEXT = /^\s*Login failed or timed out\.\s*$/;
var AUTH_REQUIRED = /^\s*Authentication required to use Cursor Agent\./;
function readCursorScreen(frame) {
  const tail = bottomLines(frame, 12).filter((l) => l.trim() !== "");
  const n = tail.length;
  if (n >= 3 && SPLASH_PROMPT.test(tail[n - 1]) && SPLASH_VERSION.test(tail[n - 2]) && SPLASH_NAME.test(tail[n - 3])) {
    return reading("waiting", "cursor.login-splash", "Press any key to log in");
  }
  if (n >= 3 && LINK_QR.test(tail[n - 1])) {
    const intro = tail.findIndex((l) => LINK_INTRO.test(l));
    if (intro >= 1 && SIGNING_IN.test(tail[intro - 1])) {
      return reading("waiting", "cursor.login-link", "Log in in your browser");
    }
  }
  const end = n >= 1 && AUTH_REQUIRED.test(tail[n - 1]) ? n - 1 : n;
  if (end >= 2 && FAILED_TEXT.test(tail[end - 1]) && FAILED_MARK.test(tail[end - 2])) {
    return reading(
      "failed",
      "cursor.login-failed",
      "Login failed or timed out."
    );
  }
  return readGenericScreen(frame);
}
var cursorAdapter = {
  id: "cursor",
  label: "Cursor CLI",
  binaries: ["agent", "cursor-agent"],
  titlePattern: null,
  settle: DEFAULT_SETTLE,
  readScreen: readCursorScreen
};

// services/attention/detector/adapters/droid.ts
var LOGIN_NOTICE = /^\s*Please login with your Factory account\b/;
var MENU_ITEM2 = /^\s*(?:>\s+|\s{2})(?:Login|Sign in to a Factory Custom Deployment|Exit)\s*$/;
var CURSOR2 = /^\s*>\s+\S/;
function readDroidScreen(frame) {
  const tail = bottomLines(frame, 8);
  const notice = tail.findIndex((l) => LOGIN_NOTICE.test(l));
  if (notice >= 0) {
    const menu = tail.slice(notice + 1).filter((l) => l.trim() !== "");
    if (menu.length >= 2 && menu.every((l) => MENU_ITEM2.test(l)) && menu.some((l) => CURSOR2.test(l))) {
      return reading(
        "waiting",
        "droid.login-menu",
        "Please login with your Factory account to continue."
      );
    }
  }
  return readGenericScreen(frame);
}
var droidAdapter = {
  id: "droid",
  label: "Factory Droid",
  binaries: ["droid"],
  titlePattern: null,
  settle: DEFAULT_SETTLE,
  readScreen: readDroidScreen
};

// services/attention/detector/adapters/grok.ts
var DIALOG_HINT4 = /^\s*↑↓ navigate\b.*\bEnter select\b/;
var CHOICE = /^\s*(?:[❯>]\s*)?\d\.\s+\S/;
var QUESTION6 = /\?\s*$/;
var BOX_TOP2 = /^\s*╭─{6,}/;
var BOX_BOTTOM3 = /^\s*╰─{6,}/;
var SPINNER5 = /\(\d+s\b[^)]*\besc to interrupt\)\s*$/;
var ERROR_ENTRY = /^\s*⏺\s+(Sorry, I encountered an error\b.*)$/;
var ENTRY3 = /^\s{0,3}(?:⏺|>)\s+\S/;
var TOOL_RESULT = /^\s*⎿\s+\S/;
function readGrokScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  if (DIALOG_HINT4.test(lines[end])) {
    let choices = 0;
    let question = null;
    for (let i = end - 1; i >= Math.max(0, end - 12); i--) {
      const line = lines[i].trim();
      if (line === "") continue;
      if (CHOICE.test(lines[i])) choices++;
      else if (QUESTION6.test(line)) {
        question = line;
        break;
      } else break;
    }
    if (choices >= 2) return reading("waiting", "grok.dialog", question);
  }
  let bottom = -1;
  for (let i = end; i >= Math.max(0, end - 3); i--) {
    if (BOX_BOTTOM3.test(lines[i])) {
      bottom = i;
      break;
    }
  }
  if (bottom < 0) return UNKNOWN;
  let top = -1;
  for (let i = bottom - 1; i >= Math.max(0, bottom - 12); i--) {
    if (BOX_TOP2.test(lines[i])) {
      top = i;
      break;
    }
  }
  if (top < 0) return UNKNOWN;
  let last = top - 1;
  while (last >= 0 && lines[last].trim() === "") last--;
  if (last < 0) return reading("done", "grok.idle-prompt");
  if (SPINNER5.test(lines[last])) return reading("working", "grok.spinner");
  if (TOOL_RESULT.test(lines[last])) {
    return reading("working", "grok.tool-result");
  }
  for (let i = last; i >= Math.max(0, last - 8); i--) {
    if (!ENTRY3.test(lines[i])) continue;
    const error = ERROR_ENTRY.exec(lines[i]);
    if (error) {
      return reading(
        "failed",
        "grok.turn-error",
        [error[1], ...lines.slice(i + 1, last + 1)].map((l) => l.trim()).join(" ")
      );
    }
    break;
  }
  return reading("done", "grok.idle-prompt");
}
var grokAdapter = {
  id: "grok",
  label: "Grok CLI",
  binaries: ["grok"],
  titlePattern: null,
  settle: DEFAULT_SETTLE,
  readScreen: readGrokScreen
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
  let inputTop = box;
  while (inputTop > 0 && BAR.test(lines[inputTop - 1])) inputTop--;
  if (inputTop > 0 && lines.slice(0, inputTop).every((l) => l.trim() === "")) {
    return reading("working", `${id}.session-starting`);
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
  settle: { ...DEFAULT_SETTLE, done: 300 },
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
  settle: { ...DEFAULT_SETTLE, done: 300 },
  readScreen: readKiloScreen
};

// services/attention/detector/adapters/pi.ts
var RULE6 = /^─{10,}\s*$/;
var SPINNER6 = /^\s?[\u2800-\u28ff]\s+\S/u;
var ERROR_LINE4 = /^\s?Error: \S/;
function readPiScreen(frame) {
  const end = lastContentRow(frame);
  if (end < 0) return UNKNOWN;
  const lines = frame.lines;
  const rules = [];
  for (let i = end; i >= Math.max(0, end - 14) && rules.length < 2; i--) {
    if (RULE6.test(lines[i])) rules.push(i);
  }
  if (rules.length < 2 || end - rules[0] > 3) return UNKNOWN;
  const top = rules[1];
  let last = top - 1;
  while (last >= 0 && lines[last].trim() === "") last--;
  if (last < 0) return reading("done", "pi.idle-prompt");
  if (SPINNER6.test(lines[last])) return reading("working", "pi.spinner");
  let first = last;
  while (first > 0 && lines[first - 1].trim() !== "") first--;
  if (ERROR_LINE4.test(lines[first])) {
    return reading(
      "failed",
      "pi.turn-error",
      lines.slice(first, last + 1).map((l) => l.trim()).join(" ")
    );
  }
  return reading("done", "pi.idle-prompt");
}
var piAdapter = {
  id: "pi",
  label: "pi",
  binaries: ["pi"],
  titlePattern: null,
  settle: { ...DEFAULT_SETTLE, done: 300 },
  readScreen: readPiScreen
};

// services/attention/detector/adapters/more.ts
var MORE_AGENT_ADAPTERS = [
  opencodeAdapter,
  copilotAdapter,
  aiderAdapter,
  crushAdapter,
  clineAdapter,
  kiloAdapter,
  continueAdapter,
  piAdapter,
  grokAdapter,
  ampAdapter,
  auggieAdapter,
  droidAdapter,
  antigravityAdapter,
  cursorAdapter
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
  settle: { ...DEFAULT_SETTLE, done: 400 },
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
