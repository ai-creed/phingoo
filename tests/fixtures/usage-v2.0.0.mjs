// Generated from git tag v2.0.0. Do not edit.
// Built with esbuild 0.25.12. The path comments esbuild emitted were rewritten
// to repo-relative paths after the build (they held a local temp directory).
// Entry file (entry.ts, in an empty temp dir next to the extracted tag):
//   export { loadPersistedState, sweepFiles } from "./services/usage/sweep.ts";
//   export { saveState } from "./services/usage/ledger-store.ts";
//   export { ezioDriver } from "./services/usage/providers/ezio.ts";
// Commands:
//   git archive -o $T/v200.tar v2.0.0 services shared
//   tar -xf $T/v200.tar -C $T
//   esbuild $T/entry.ts --bundle --platform=node --format=esm --outfile=tests/fixtures/usage-v2.0.0.mjs
// services/usage/sweep.ts
import { existsSync, statSync as statSync3 } from "node:fs";

// services/usage/batch.ts
function processInBatches(items, batchSize, step, onBatch) {
  return new Promise((resolve, reject) => {
    if (items.length === 0) {
      resolve();
      return;
    }
    let i = 0;
    const tick = () => {
      try {
        const end = Math.min(i + batchSize, items.length);
        for (; i < end; i++) step(items[i]);
        onBatch?.();
      } catch (err) {
        reject(err);
        return;
      }
      if (i < items.length) setImmediate(tick);
      else resolve();
    };
    setImmediate(tick);
  });
}

// shared/models/usage.ts
var CODEX_SAME_WINDOW_TOLERANCE_MS = 10 * 6e4;

// services/usage/token-math.ts
var n = (v) => typeof v === "number" && Number.isFinite(v) ? v : 0;
function haxTokens(u) {
  const output = n(u.output);
  const input = Math.max(0, n(u.input) - n(u.cached));
  return { input, output, billable: input + output, raw: n(u.input) + output };
}

// services/usage/codex-source.ts
function mergeWindow(a, b) {
  if (!a || !b) return a ?? b;
  if (Math.abs(a.resetsAtMs - b.resetsAtMs) <= CODEX_SAME_WINDOW_TOLERANCE_MS)
    return b.usedPercent > a.usedPercent ? b : a;
  return b.resetsAtMs > a.resetsAtMs ? b : a;
}
function mergeCodexLimits(prev, next) {
  if (!prev) return next;
  const newer = next.capturedAtMs >= prev.capturedAtMs ? next : prev;
  return {
    capturedAtMs: newer.capturedAtMs,
    planType: newer.planType,
    primary: mergeWindow(prev.primary, next.primary),
    secondary: mergeWindow(prev.secondary, next.secondary)
  };
}

// services/usage/incremental-reader.ts
import { closeSync, openSync, readSync, statSync } from "node:fs";
function readNewLines(file, fromOffset, keep, toOffset) {
  let size;
  try {
    size = statSync(file).size;
  } catch {
    return { lines: [], offset: fromOffset, unreadable: true };
  }
  const end = toOffset !== void 0 ? Math.min(toOffset, size) : size;
  let start = fromOffset;
  if (size < fromOffset) start = 0;
  if (end <= start) return { lines: [], offset: start };
  let fd;
  try {
    fd = openSync(file, "r");
  } catch {
    return { lines: [], offset: start, unreadable: true };
  }
  try {
    const buf = Buffer.allocUnsafe(end - start);
    readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    const lastNl = text.lastIndexOf("\n");
    const complete = lastNl === -1 ? "" : text.slice(0, lastNl);
    const consumedBytes = lastNl === -1 ? 0 : Buffer.byteLength(text.slice(0, lastNl + 1), "utf8");
    const lines = complete.length === 0 ? [] : complete.split("\n").filter((l) => l.length > 0 && keep(l));
    return { lines, offset: start + consumedBytes };
  } finally {
    closeSync(fd);
  }
}

// services/usage/ledger.ts
var BUCKET_SEP = "\0";
function createLedger() {
  return { days: /* @__PURE__ */ new Map() };
}
function createSession() {
  return { since: /* @__PURE__ */ new Map(), hourly: /* @__PURE__ */ new Map() };
}
function bucketKey(cwd, provider, model) {
  return `${cwd}${BUCKET_SEP}${provider}${BUCKET_SEP}${model}`;
}
function parseBucketKey(key) {
  const parts = key.split(BUCKET_SEP);
  return {
    cwd: parts[0] ?? "",
    provider: parts[1] ?? "",
    model: parts[2] ?? ""
  };
}
function emptyTotals() {
  return { input: 0, output: 0, billable: 0, raw: 0 };
}
function addEvent(target, e) {
  target.input += e.input;
  target.output += e.output;
  target.billable += e.billable;
  target.raw += e.raw;
}
function startOfLocalDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
function startOfHour(ms) {
  const d = new Date(ms);
  d.setMinutes(0, 0, 0);
  return d.getTime();
}
function ingestEvent(ledger, session, e, launchMs) {
  const key = bucketKey(e.cwd, e.provider, e.model);
  const day = startOfLocalDay(e.timestampMs);
  let dayMap = ledger.days.get(day);
  if (!dayMap) {
    dayMap = /* @__PURE__ */ new Map();
    ledger.days.set(day, dayMap);
  }
  let lt = dayMap.get(key);
  if (!lt) {
    lt = emptyTotals();
    dayMap.set(key, lt);
  }
  addEvent(lt, e);
  if (e.timestampMs >= launchMs) {
    let st = session.since.get(key);
    if (!st) {
      st = emptyTotals();
      session.since.set(key, st);
    }
    addEvent(st, e);
    const hour = startOfHour(e.timestampMs);
    const rec = session.hourly.get(hour) ?? {};
    rec[e.provider] = (rec[e.provider] ?? 0) + e.billable;
    session.hourly.set(hour, rec);
  }
}
function recordContribution(contrib, dayStartMs, key, e) {
  const dk = String(dayStartMs);
  const day = contrib[dk] ?? (contrib[dk] = {});
  const t = day[key] ?? (day[key] = emptyTotals());
  addEvent(t, e);
}
function applyContribution(ledger, contrib, sign) {
  for (const [dk, buckets] of Object.entries(contrib)) {
    const day = Number(dk);
    let dayMap = ledger.days.get(day);
    if (!dayMap) {
      if (sign < 0) continue;
      dayMap = /* @__PURE__ */ new Map();
      ledger.days.set(day, dayMap);
    }
    for (const [key, t] of Object.entries(buckets)) {
      let cur = dayMap.get(key);
      if (!cur) {
        cur = emptyTotals();
        dayMap.set(key, cur);
      }
      cur.input += sign * t.input;
      cur.output += sign * t.output;
      cur.billable += sign * t.billable;
      cur.raw += sign * t.raw;
    }
  }
}

// services/usage/ledger-store.ts
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
var LEDGER_VERSION = 3;
var CORRUPT_DAY_KEY = 17828388e5;
var CORRUPT_BUCKET_KEY = `SMOKE-perEvent-test${BUCKET_SEP}ezio${BUCKET_SEP}gpt-5-codex`;
var RETIRED_EZIO_ROOT = "/.local/state/ezio/sessions/";
function migrateStateV2toV3(ledger, offsets) {
  const day = ledger.days.get(CORRUPT_DAY_KEY);
  const parsed = parseBucketKey(CORRUPT_BUCKET_KEY);
  if (day?.has(CORRUPT_BUCKET_KEY) && parsed.provider === "ezio" && parsed.model === "gpt-5-codex") {
    day.delete(CORRUPT_BUCKET_KEY);
    if (day.size === 0) ledger.days.delete(CORRUPT_DAY_KEY);
  }
  for (const path of [...offsets.keys()]) {
    if (path.includes(RETIRED_EZIO_ROOT)) offsets.delete(path);
  }
}
function serializeLedger(ledger) {
  const days = {};
  for (const [day, buckets] of ledger.days) {
    const rec = {};
    for (const [key, t] of buckets) rec[key] = t;
    days[String(day)] = rec;
  }
  return { version: LEDGER_VERSION, days };
}
function isTotals(v) {
  return typeof v === "object" && v !== null && typeof v.input === "number" && typeof v.output === "number" && typeof v.billable === "number" && typeof v.raw === "number";
}
function deserializeLedger(raw) {
  if (typeof raw !== "object" || raw === null) return null;
  const obj = raw;
  if (obj.version !== 2 && obj.version !== LEDGER_VERSION || typeof obj.days !== "object" || obj.days === null) {
    return null;
  }
  const ledger = createLedger();
  for (const [dayStr, buckets] of Object.entries(obj.days)) {
    const day = Number(dayStr);
    if (!Number.isFinite(day) || typeof buckets !== "object" || buckets === null)
      continue;
    const map = /* @__PURE__ */ new Map();
    for (const [key, t] of Object.entries(buckets)) {
      if (!isTotals(t)) continue;
      const dst = emptyTotals();
      dst.input = t.input;
      dst.output = t.output;
      dst.billable = t.billable;
      dst.raw = t.raw;
      map.set(key, dst);
    }
    ledger.days.set(day, map);
  }
  return ledger;
}
function saveState(path, ledger, offsets, codexLimits) {
  const payload = {
    ...serializeLedger(ledger),
    offsets: Object.fromEntries(offsets),
    // Last-known codex rate limits, cached so the "Codex limits" gauge survives a
    // restart (the worker no longer re-reads old log files on launch, so it would
    // otherwise show nothing until codex next appends a rate-limit line).
    codexLimits
  };
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(payload), "utf8");
  renameSync(tmp, path);
}
function loadState(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
  const ledger = deserializeLedger(raw);
  if (!ledger) return null;
  const offsetsRaw = raw.offsets;
  if (typeof offsetsRaw !== "object" || offsetsRaw === null) return null;
  const offsets = new Map(
    Object.entries(offsetsRaw)
  );
  if (raw.version === 2) {
    migrateStateV2toV3(ledger, offsets);
  }
  const cl = raw.codexLimits;
  const parsed = cl && typeof cl === "object" ? cl : null;
  const codexLimits = parsed && (parsed.primary || parsed.secondary) ? parsed : null;
  return { ledger, offsets, codexLimits };
}

// services/usage/scanner.ts
import { readdirSync, statSync as statSync2 } from "node:fs";
import { join } from "node:path";
function listJsonl(dir, out) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const full = join(dir, name);
    let st;
    try {
      st = statSync2(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) listJsonl(full, out);
    else if (st.isFile() && full.endsWith(".jsonl")) out.push(full);
  }
}
function changed(file, cache) {
  let st;
  try {
    st = statSync2(file);
  } catch {
    return null;
  }
  const mtime = st.mtimeMs;
  const prev = cache.get(file);
  if (prev && prev.mtime === mtime) return null;
  let from = prev?.offset ?? 0;
  const truncated = !!prev && st.size < prev.offset;
  if (truncated) from = 0;
  return { from, mtime, truncated };
}
function listJsonlFiles(root) {
  const out = [];
  listJsonl(root, out);
  return out.sort();
}
function processJsonlFile(driver, file, cache, h) {
  const ch = changed(file, cache);
  if (!ch) return;
  const prev = cache.get(file);
  let subtract = null;
  const staged = [];
  if (ch.truncated) {
    if (prev?.contribution) {
      subtract = prev.contribution;
    } else {
      h.onSealedTruncation();
      return;
    }
  }
  const ctx = {
    ...driver.seedCtx?.(file) ?? {},
    ...prev?.ctx ?? {}
  };
  if (ch.from > 0 && driver.recoverCtx && !ctx.cwd) {
    Object.assign(ctx, driver.recoverCtx(file, ch.from));
  }
  const keep = driver.keep ?? (() => true);
  const { lines, offset, unreadable } = readNewLines(file, ch.from, keep);
  if (unreadable) return;
  const fileMtime = driver.capabilities.timeSource === "file-mtime";
  const contribution = ch.truncated ? {} : structuredClone(prev?.contribution ?? {});
  const stagedLimits = [];
  for (const line of lines) {
    const r = driver.parseLine?.(line, ctx);
    if (!r) continue;
    if (r.limits) stagedLimits.push(r.limits);
    if (r.event) {
      if (fileMtime || !r.event.timestampMs) r.event.timestampMs = ch.mtime;
      staged.push(r.event);
      recordContribution(
        contribution,
        startOfLocalDay(r.event.timestampMs),
        bucketKey(r.event.cwd, r.event.provider, r.event.model),
        r.event
      );
    }
  }
  if (subtract) h.onSubtract(subtract);
  for (const limits of stagedLimits) h.onLimits(driver.id, limits);
  for (const event of staged) h.ingest(event);
  cache.set(file, { offset, mtime: ch.mtime, ctx, contribution });
}

// services/usage/sweep.ts
function createSweepState(offsets = /* @__PURE__ */ new Map()) {
  return {
    ledger: createLedger(),
    session: createSession(),
    offsets,
    providersWithData: /* @__PURE__ */ new Set(),
    codexLimits: null
  };
}
function resetState(s) {
  s.ledger = createLedger();
  s.session = createSession();
  s.offsets.clear();
  s.providersWithData.clear();
  s.codexLimits = null;
}
var SweepFileError = class extends Error {
  constructor(file, cause) {
    super(`usage sweep failed on ${file}: ${String(cause)}`);
    this.file = file;
    this.cause = cause;
    this.name = "SweepFileError";
  }
};
async function sweepFiles(state, drivers, home, launchMs, batchSize, onProgress, skipFile, onFileDone) {
  let sealedTruncation = false;
  const handlers = {
    ingest: (e) => {
      ingestEvent(state.ledger, state.session, e, launchMs);
      state.providersWithData.add(e.provider);
    },
    onLimits: (id, rl) => {
      if (id === "codex")
        state.codexLimits = mergeCodexLimits(state.codexLimits, rl);
    },
    onSubtract: (contrib) => applyContribution(state.ledger, contrib, -1),
    onSealedTruncation: () => {
      sealedTruncation = true;
    }
  };
  const scanPass = async () => {
    for (const driver of drivers) {
      for (const root of driver.roots(home)) {
        const files = existsSync(root) ? listJsonlFiles(root) : [];
        await processInBatches(
          files,
          batchSize,
          (file) => {
            if (sealedTruncation || skipFile?.(file)) return;
            try {
              processJsonlFile(driver, file, state.offsets, handlers);
              onFileDone?.(file);
            } catch (err) {
              throw new SweepFileError(file, err);
            }
          },
          onProgress
        );
        if (sealedTruncation) return;
      }
    }
  };
  await scanPass();
  if (sealedTruncation) {
    resetState(state);
    sealedTruncation = false;
    await scanPass();
    return { rebuilt: true };
  }
  return { rebuilt: false };
}
function loadPersistedState(statePath) {
  const st = loadState(statePath);
  if (!st) return createSweepState();
  const state = createSweepState(st.offsets);
  state.ledger = st.ledger;
  state.codexLimits = st.codexLimits;
  return state;
}
var LIMITS_RECENT_WINDOW_MS = 5 * 36e5;

// services/usage/providers/ezio.ts
import { basename, join as join2 } from "node:path";

// services/usage/hax-source.ts
var HAX_USAGE_MARKER = '"turn_usage"';
var HAX_HEADER_MARKER = '"type":"session"';
function isPlainObject(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function parseHaxLine(line, ctx) {
  if (!line.includes(HAX_USAGE_MARKER) && !line.includes(HAX_HEADER_MARKER)) {
    return null;
  }
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(obj)) return null;
  if (obj.type === "session") {
    if (typeof obj.cwd === "string") ctx.cwd = obj.cwd;
    if (typeof obj.id === "string") ctx.sessionId = obj.id;
    return null;
  }
  if (obj.kind !== "turn_usage") return null;
  if (!isPlainObject(obj.usage)) return null;
  const t = haxTokens(obj.usage);
  return {
    provider: "ezio",
    timestampMs: 0,
    cwd: ctx.cwd ?? "",
    sessionId: ctx.sessionId ?? "",
    model: typeof obj.model === "string" ? obj.model : "",
    input: t.input,
    output: t.output,
    billable: t.billable,
    raw: t.raw
  };
}

// services/usage/providers/ezio.ts
var ezioDriver = {
  id: "ezio",
  capabilities: {
    tokenLog: true,
    storeKind: "jsonl-tree",
    timeSource: "file-mtime",
    // turn_usage rows carry no per-row timestamp
    cwdSource: "in-line",
    // absolute cwd from the session header line
    nativeLimits: false
  },
  roots: (home) => [join2(home, ".local", "state", "hax", "sessions")],
  keep: (line) => line.includes(HAX_USAGE_MARKER) || line.includes(HAX_HEADER_MARKER),
  // Filename (sans .jsonl) is a fallback session id; the header overwrites it
  // with the protocol uuid. cwd is NOT seeded from the directory name — the
  // hax dir slug is lossy AND a different format from ezioSlug (dots kept).
  seedCtx: (file) => ({ sessionId: basename(file).replace(/\.jsonl$/, "") }),
  parseLine: (line, ctx) => {
    const event = parseHaxLine(line, ctx);
    return event ? { event } : {};
  }
};
export {
  ezioDriver,
  loadPersistedState,
  saveState,
  sweepFiles
};
