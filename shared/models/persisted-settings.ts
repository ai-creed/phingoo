import { z } from "zod";
import {
	RestorePreferenceSchema,
	UsageTelemetrySettingsSchema,
} from "./persisted-workspace-state";

export const ThemeModeSchema = z.enum([
	"light",
	"dark",
	"system",
	"warm",
	"tui",
]);
export const RestoreDepthSchema = z.enum([
	"stateEagerTerminalsLazy",
	"activeOnly",
]);
export const AgentResumeModeSchema = z.enum(["auto", "manual", "off"]);

/** Umbrella §10: host↔relay transport is WSS-only — wss: scheme, no query/fragment. */
export function isValidRelayBaseUrl(value: string): boolean {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return false;
	}
	return url.protocol === "wss:" && url.search === "" && url.hash === "";
}

const RelayBaseUrlSchema = z
	.string()
	.refine((v) => v === "" || isValidRelayBaseUrl(v), {
		message: "relayBaseUrl must be a wss:// URL without query or fragment",
	})
	.transform((v) => v.replace(/\/+$/, ""));

export const PhoneBridgeSettingsSchema = z.object({
	enabled: z.boolean(),
	// Kill switch for the push-wake sender/handlers; the bridge itself stays up.
	pushWakeEnabled: z.boolean().default(true),
	// Live disarm switch for phone→PTY input (pty-input child spec §2).
	// Default ON: granting control:pty-write at pairing is the deliberate,
	// re-pair-gated opt-in; this toggle exists to disarm without unpairing.
	ptyInputEnabled: z.boolean().default(true),
	relayBaseUrl: RelayBaseUrlSchema.default(""),
});

// Range mirrors MIN/MAX_TERMINAL_FONT_SIZE in use-terminal-font-size.ts.
const TerminalFontSizeSchema = z.number().int().min(10).max(20);

const TerminalConfirmSchema = z.object({
	restart: z.boolean().default(true),
	close: z.boolean().default(true),
});

// shared/ cannot import src/, so these bounds repeat VIEWER_RATIO_MIN/MAX in
// companion-layout.ts and REVIEW_RAIL_MIN/MAX.
const CompanionViewerSplitRatioSchema = z.number().min(0.3).max(0.7);
const CompanionViewerRailWidthSchema = z.number().int().min(240).max(520);

const CompanionViewerSchema = z.object({
	splitRatio: CompanionViewerSplitRatioSchema.default(0.5),
	railPinned: z.boolean().default(false),
	railWidth: CompanionViewerRailWidthSchema.default(320),
});

export const AttentionDetectorModeSchema = z.enum(["screen", "legacy"]);

// Attention detector + desktop notifications (spec 2026-12-25). `detector`
// picks the engine: "screen" = the zero-token detector in main (rendered
// screen + hooks + transcript); "legacy" = the renderer regex classifier
// only, kept so the owner can compare the two.
const AttentionSettingsSchema = z.object({
	detector: AttentionDetectorModeSchema.default("screen"),
	notifications: z.boolean().default(true),
	sound: z.boolean().default(true),
	notifyWaiting: z.boolean().default(true),
	notifyFailed: z.boolean().default(false),
	notifyDone: z.boolean().default(false),
});

export const PersistedSettingsV1Schema = z.object({
	version: z.literal(1),
	theme: ThemeModeSchema.default("system"),
	terminalFontSize: TerminalFontSizeSchema.default(13),
	restorePreference: RestorePreferenceSchema.default("prompt"),
	restoreDepth: RestoreDepthSchema.default("stateEagerTerminalsLazy"),
	agentResume: AgentResumeModeSchema.default("auto"),
	usageTelemetry: UsageTelemetrySettingsSchema.default({
		enabled: true,
		includeUntracked: false,
		codexLimitAlerts: true,
		chipRange: "week",
		insights: { enabled: true, noticeShown: false },
	}),
	phoneBridge: PhoneBridgeSettingsSchema.default({
		enabled: false,
		pushWakeEnabled: true,
		ptyInputEnabled: true,
		relayBaseUrl: "",
	}),
	terminalConfirm: TerminalConfirmSchema.default({
		restart: true,
		close: true,
	}),
	companionViewer: CompanionViewerSchema.default({
		splitRatio: 0.5,
		railPinned: false,
		railWidth: 320,
	}),
	attention: AttentionSettingsSchema.default({
		detector: "screen",
		notifications: true,
		sound: true,
		notifyWaiting: true,
		notifyFailed: false,
		notifyDone: false,
	}),
});

export type AttentionDetectorMode = z.infer<typeof AttentionDetectorModeSchema>;
export type AttentionSettings = z.infer<typeof AttentionSettingsSchema>;
export type ThemeMode = z.infer<typeof ThemeModeSchema>;
export type RestoreDepth = z.infer<typeof RestoreDepthSchema>;
export type AgentResumeMode = z.infer<typeof AgentResumeModeSchema>;
export type PersistedSettingsV1 = z.infer<typeof PersistedSettingsV1Schema>;

// Bare (non-`.default()`) mirror of UsageTelemetrySettingsSchema's fields, for
// the same reason the top-level fields below avoid `.default()` (see comment
// below): reusing UsageTelemetrySettingsSchema as-is for the nested
// `usageTelemetry` patch would mean a sub-patch of just `{ enabled: false }`
// re-injects zod's own defaults (`includeUntracked: false`, `chipRange:
// "week"`) as explicit values on parse — verified via a standalone repro —
// silently discarding whatever SettingsService.writeState()'s deep-merge was
// meant to preserve.
const InsightsPatchSchema = z.object({
	enabled: z.boolean().optional(),
	noticeShown: z.boolean().optional(),
});
const UsageTelemetryPatchSchema = z.object({
	enabled: z.boolean().optional(),
	includeUntracked: z.boolean().optional(),
	chipRange: z.enum(["week", "month"]).optional(),
	codexLimitAlerts: z.boolean().optional(),
	insights: InsightsPatchSchema.optional(),
});

const PhoneBridgePatchSchema = z.object({
	enabled: z.boolean().optional(),
	pushWakeEnabled: z.boolean().optional(),
	ptyInputEnabled: z.boolean().optional(),
	relayBaseUrl: RelayBaseUrlSchema.optional(),
});

const TerminalConfirmPatchSchema = z.object({
	restart: z.boolean().optional(),
	close: z.boolean().optional(),
});

const CompanionViewerPatchSchema = z.object({
	splitRatio: CompanionViewerSplitRatioSchema.optional(),
	railPinned: z.boolean().optional(),
	railWidth: CompanionViewerRailWidthSchema.optional(),
});

const AttentionPatchSchema = z.object({
	detector: AttentionDetectorModeSchema.optional(),
	notifications: z.boolean().optional(),
	sound: z.boolean().optional(),
	notifyWaiting: z.boolean().optional(),
	notifyFailed: z.boolean().optional(),
	notifyDone: z.boolean().optional(),
});

// Built from the bare (non-`.default()`) field schemas rather than
// `PersistedSettingsV1Schema.omit({version:true}).partial()`: in zod v4 a
// field's `.default()` resolves on `undefined` input regardless of
// `.optional()`/`.partial()` wrapping order (verified for both `.partial()`
// and `.strict().partial()`), so the omit+partial derivation fills in every
// default instead of leaving unset keys absent. `.strict()` is intentionally
// not applied either — unknown keys (e.g. a stray `version`) are silently
// stripped by the default object mode instead of rejected.
export const SettingsPatchSchema = z.object({
	theme: ThemeModeSchema.optional(),
	terminalFontSize: TerminalFontSizeSchema.optional(),
	restorePreference: RestorePreferenceSchema.optional(),
	restoreDepth: RestoreDepthSchema.optional(),
	agentResume: AgentResumeModeSchema.optional(),
	usageTelemetry: UsageTelemetryPatchSchema.optional(),
	phoneBridge: PhoneBridgePatchSchema.optional(),
	terminalConfirm: TerminalConfirmPatchSchema.optional(),
	companionViewer: CompanionViewerPatchSchema.optional(),
	attention: AttentionPatchSchema.optional(),
});
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const DEFAULT_PERSISTED_SETTINGS: PersistedSettingsV1 =
	PersistedSettingsV1Schema.parse({ version: 1 });

/** Single source of truth for the phone-bridge feature gate (spec D2). */
export function isPhoneBridgeEnabled(s: PersistedSettingsV1): boolean {
	return s.phoneBridge.enabled;
}

/** Push-wake feature gate (spec Arc B): behind isPhoneBridgeEnabled at runtime. */
export function isPushWakeEnabled(s: PersistedSettingsV1): boolean {
	return s.phoneBridge.pushWakeEnabled;
}

/** PTY-input disarm gate (pty-input child spec §2): default ON; the pairing
 * grant is the opt-in, this is the live disarm switch. */
export function isPtyInputEnabled(s: PersistedSettingsV1): boolean {
	return s.phoneBridge.ptyInputEnabled;
}
