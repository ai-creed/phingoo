import Editor, { type OnMount } from "@monaco-editor/react";
import {
	forwardRef,
	useCallback,
	useEffect,
	useImperativeHandle,
	useMemo,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { files } from "../../../lib/desktop-client";
import { app } from "../../../lib/desktop-client";
import type { ResolvedTheme } from "../../../lib/use-theme";
import type { WorktreeSession } from "../../../../shared/models/worktree-session";
import { isEditable } from "../../../../shared/editor/editable-files";
import { languageForBasename } from "../logic/language-for-basename.js";
import { ConfirmCloseDialog } from "./ConfirmCloseDialog";
import { EditorDirtyBar } from "./EditorDirtyBar";
import { SaveConflictDialog } from "./SaveConflictDialog";
import { FileLoadingState, FileNotFoundState } from "./FileStates";
import { registerInlineEditor } from "../inline-editor-registry";
import { sameEditorText, withOriginalBom } from "../logic/editor-text";
import { setActiveViewerFile } from "../../code-nav/nav/active-viewer-file";

type MonacoEditorInstance = Parameters<OnMount>[0];

export type InlineEditorHandle = {
	requestSwitch: () => Promise<"proceed" | "cancel">;
};

export type InlineEditorPendingReveal = NonNullable<
	WorktreeSession["pendingReveal"]
>;

export type InlineEditorProps = {
	workspaceId: string;
	worktreeId: string;
	relativePath: string;
	resolvedTheme: ResolvedTheme;
	onSaved?: () => void;
	onDirtyChange?: (dirty: boolean) => void;
	pendingReveal?: InlineEditorPendingReveal | null;
	onConsumePendingReveal?: () => void;
	/** Advances on a refresh: a clean open file is read from disk again. */
	reloadKey?: number;
	onSearchFiles?: () => void;
	onClose?: () => void;
};

const MONACO_OPTIONS = {
	fontSize: 12,
	minimap: { enabled: false },
	lineNumbers: "on" as const,
	quickSuggestions: false,
	suggestOnTriggerCharacters: false,
	wordBasedSuggestions: "off" as const,
};

type LoadState =
	| { kind: "loading" }
	| {
			kind: "editable";
			content: string;
			mtimeMs: number;
			language: string;
	  }
	| { kind: "readonly"; content: string; language: string }
	| {
			kind: "error";
			message: string;
			reason: string;
	  };

const identityOf = (...file: [string, string, string]) => file.join("\u0000");

/** Text the app puts in the editor itself; typing never goes this way. */
function showInEditor(editor: MonacoEditorInstance | null, text: string): void {
	if (editor && editor.getValue() !== text) editor.setValue?.(text);
}

function describeOpenForEditReason(reason: string): string {
	switch (reason) {
		case "not-found":
			return "File not found.";
		case "binary":
			return "Binary file — editor not available.";
		case "too-large":
			return "File too large to edit.";
		case "not-editable":
			return "File type not editable.";
		case "permission-denied":
			return "Permission denied.";
		case "path-escape":
			return "Refused: path escapes the worktree.";
		default:
			return "Couldn't open the file.";
	}
}

function describeReadReason(kind: string, size?: number): string {
	if (kind === "too-large")
		return `File too large to display${
			size ? ` (${size.toLocaleString()} bytes)` : ""
		}.`;
	if (kind === "binary") return "Binary file — preview not available.";
	if (kind === "not-found") return "File not found.";
	return "Couldn't load file contents.";
}

function describeSaveReason(reason: string): string {
	switch (reason) {
		case "permission-denied":
			return "Permission denied.";
		case "disk-full":
			return "Disk full.";
		case "not-found":
			return "File no longer exists.";
		case "not-editable":
			return "File type not editable.";
		case "path-escape":
			return "Refused: path escapes the worktree.";
		default:
			return "Save failed.";
	}
}

// Files-mode in-place editor. When the file basename is whitelisted, mounts
// Monaco editable and tracks dirty state against the loaded pristine content +
// mtime. Otherwise mounts read-only via files.read. ⌘S saves through
// files.save with the loaded mtime; mtime conflict opens SaveConflictDialog.
// The exposed requestSwitch handle lets the parent gate file/worktree
// switches when the buffer is dirty.
export const InlineEditor = forwardRef<InlineEditorHandle, InlineEditorProps>(
	function InlineEditor(
		{
			workspaceId,
			worktreeId,
			relativePath,
			resolvedTheme,
			onSaved,
			onDirtyChange,
			pendingReveal,
			reloadKey,
			onConsumePendingReveal,
			onSearchFiles,
			onClose,
		},
		ref,
	) {
		const basename = useMemo(
			() => relativePath.split("/").pop() ?? relativePath,
			[relativePath],
		);
		const canEdit = useMemo(() => isEditable(basename), [basename]);
		const monacoTheme = resolvedTheme === "light" ? "vs" : "vs-dark";

		const [load, setLoad] = useState<LoadState>({ kind: "loading" });
		const [pristineContent, setPristineContent] = useState("");
		const [pristineMtimeMs, setPristineMtimeMs] = useState(0);
		const [buffer, setBuffer] = useState("");
		const [saving, setSaving] = useState(false);
		const [conflict, setConflict] = useState<{ currentMtimeMs: number } | null>(
			null,
		);
		const [confirmSwitch, setConfirmSwitch] = useState(false);
		const [status, setStatus] = useState<{
			kind: "saved" | "error";
			message: string;
		} | null>(null);

		const editorRef = useRef<MonacoEditorInstance | null>(null);
		const switchResolverRef = useRef<
			((decision: "proceed" | "cancel") => void) | null
		>(null);

		const dirty =
			load.kind === "editable" && !sameEditorText(buffer, pristineContent);

		// Push dirty bit to main + notify parent on every transition.
		useEffect(() => {
			onDirtyChange?.(dirty);
			void app.setEditorDirty({
				workspaceId,
				worktreeId,
				relativePath,
				dirty,
			});
			return () => {
				// On unmount or key change, clear the dirty bit for this file so the
				// close-gate doesn't keep blocking a stale buffer.
				void app.setEditorDirty({
					workspaceId,
					worktreeId,
					relativePath,
					dirty: false,
				});
			};
		}, [dirty, workspaceId, worktreeId, relativePath, onDirtyChange]);

		const identity = identityOf(workspaceId, worktreeId, relativePath);
		// What the identity of this same file becomes when its worktree moves.
		const movedToRef = useRef<string | null>(null);
		// The component is reused across files and resets `load` in an effect, so
		// for one render the previous file still looks loaded. These record which
		// file each successful load and each Monaco mount was for.
		const [loadedIdentity, setLoadedIdentity] = useState<string | null>(null);
		const [mountedIdentity, setMountedIdentity] = useState<string | null>(null);
		// When the read behind the shown text started. A reveal captured after it
		// was printed against newer text, so the file is read again first.
		const [readAt, setReadAt] = useState(0);

		// Initial load, keyed on file identity.
		useEffect(() => {
			let cancelled = false;
			const cleanUp = () => {
				cancelled = true;
				// The prompt belongs to the file that is going away: whoever asked
				// must not be left waiting on an answer nobody can give.
				switchResolverRef.current?.("cancel");
				switchResolverRef.current = null;
			};
			const hasMoved = movedToRef.current === identity;
			movedToRef.current = null;
			if (hasMoved && latestRef.current.isDirty()) {
				setLoadedIdentity(identity);
				setMountedIdentity(identity);
				setConfirmSwitch(false);
				return cleanUp;
			}
			const startedAt = Date.now();
			setReadAt(startedAt);
			setLoad({ kind: "loading" });
			setLoadedIdentity(null);
			setMountedIdentity(null);
			editorRef.current = null;
			setBuffer("");
			setPristineContent("");
			setPristineMtimeMs(0);
			setStatus(null);
			setConflict(null);
			setConfirmSwitch(false);

			(async () => {
				if (canEdit) {
					try {
						const r = await files.openForEdit(
							workspaceId,
							worktreeId,
							relativePath,
						);
						if (cancelled) return;
						if (r.ok) {
							setPristineContent(r.content);
							setPristineMtimeMs(r.mtimeMs);
							setBuffer(r.content);
							setLoadedIdentity(identity);
							setLoad({
								kind: "editable",
								content: r.content,
								mtimeMs: r.mtimeMs,
								language: languageForBasename(basename),
							});
						} else {
							setLoad({
								kind: "error",
								message: describeOpenForEditReason(r.reason),
								reason: r.reason,
							});
						}
					} catch {
						if (!cancelled)
							setLoad({
								kind: "error",
								message: "Couldn't open the file.",
								reason: "exception",
							});
					}
				} else {
					try {
						const r = await files.read(workspaceId, worktreeId, relativePath);
						if (cancelled) return;
						if (r.ok) {
							setLoadedIdentity(identity);
							setLoad({
								kind: "readonly",
								content: r.view.content,
								language: r.view.language,
							});
						} else {
							setLoad({
								kind: "error",
								message: describeReadReason(
									r.reason.kind,
									r.reason.kind === "too-large" ? r.reason.size : undefined,
								),
								reason: r.reason.kind,
							});
						}
					} catch {
						if (!cancelled)
							setLoad({
								kind: "error",
								message: "Couldn't load file contents.",
								reason: "exception",
							});
					}
				}
			})();

			return cleanUp;
		}, [identity, workspaceId, worktreeId, relativePath, basename, canEdit]);

		const handleMount: OnMount = useCallback(
			(editor, monacoInstance) => {
				editorRef.current = editor;
				setMountedIdentity(identity);
				// Code nav returns all ranked definitions; jump to the top one on
				// cmd+click/F12 instead of opening the multi-result peek (⌥F12 still
				// peeks the full list). Monaco peeks on >1 result by default.
				editor.updateOptions?.({
					gotoLocation: {
						multipleDefinitions: "goto",
						multipleDeclarations: "goto",
						multipleTypeDefinitions: "goto",
						multipleImplementations: "goto",
					},
				});
				// E2E hook: expose the live editor instance so Playwright can drive
				// the same Monaco actions cmd+click invokes (revealDefinition) —
				// monaco's module singleton is loaded by @monaco-editor/react and
				// not the same as code-nav's bundle, so an editor handle is the
				// only reliable bridge. Harmless in prod.
				if (typeof window !== "undefined") {
					(
						window as unknown as {
							__codeNavTestInlineEditor?: typeof editor;
						}
					).__codeNavTestInlineEditor = editor;
				}
				// Register code-nav providers + cortex:// openers on the EXACT monaco
				// instance this editor uses (the second onMount arg). That is the
				// singleton whose StandaloneServices the gotoDefinition / openLink
				// actions resolve, so our handlers actually fire. Lazy-imported so
				// jsdom App tests don't pull monaco internals at import time.
				void import("../../code-nav/monaco/register")
					.then(({ ensureCortexNavRegistered }) =>
						ensureCortexNavRegistered(monacoInstance),
					)
					.catch(() => {});
			},
			[identity],
		);

		// Publish the viewed file for code-nav: the editor model is inmemory://, so
		// definition ranking (imports, this./self. hints) and "which declaration is
		// under the cursor" for Find References need it from here.
		useEffect(() => {
			setActiveViewerFile(relativePath);
			return () => setActiveViewerFile(null);
		}, [relativePath]);

		// Apply a one-shot pendingReveal once Monaco is ready and the file has
		// loaded. Mirrors the pendingCommentJump pattern in App.tsx — reveal
		// then dispatch consume so the same target isn't replayed on remount.
		const revealAt =
			pendingReveal?.relativePath === relativePath
				? pendingReveal.capturedAt
				: 0;
		// Unsaved text is never replaced, so a reveal does not wait on it.
		const revealWaitsForRead =
			loadedIdentity === identity && revealAt > readAt && !dirty;
		const revealReady =
			loadedIdentity === identity &&
			mountedIdentity === identity &&
			!revealWaitsForRead;
		useEffect(() => {
			if (!revealReady || !pendingReveal) return;
			if (pendingReveal.relativePath !== relativePath) return;
			const editor = editorRef.current;
			if (!editor) return;
			if (pendingReveal.line !== null) {
				editor.revealLineInCenter(pendingReveal.line);
				if (pendingReveal.column !== undefined) {
					editor.setPosition({
						lineNumber: pendingReveal.line,
						column: pendingReveal.column,
					});
					if (!pendingReveal.keepFocus) editor.focus();
				}
			}
			onConsumePendingReveal?.();
		}, [revealReady, relativePath, pendingReveal, onConsumePendingReveal]);

		const runSave = useCallback(
			async (expectedMtimeMs: number, editorText: string): Promise<boolean> => {
				if (saving) return false;
				const content = withOriginalBom(editorText, pristineContent);
				setSaving(true);
				setStatus(null);
				try {
					const result = await files.save({
						workspaceId,
						worktreeId,
						relativePath,
						content,
						expectedMtimeMs,
					});
					// It tells nothing about the file that is shown by now.
					if (latestRef.current.identity !== identity) return false;
					if (result.ok) {
						setPristineContent(content);
						setPristineMtimeMs(result.mtimeMs);
						setBuffer(editorText);
						setStatus({
							kind: "saved",
							message: `Saved ${new Date().toLocaleTimeString()}`,
						});
						onSaved?.();
						return true;
					}
					if (result.reason === "mtime-conflict") {
						setConflict({ currentMtimeMs: result.currentMtimeMs });
						return false;
					}
					setStatus({
						kind: "error",
						message: describeSaveReason(result.reason),
					});
					return false;
				} catch {
					setStatus({
						kind: "error",
						message: "Save failed: unexpected error",
					});
					return false;
				} finally {
					setSaving(false);
				}
			},
			[
				identity,
				onSaved,
				pristineContent,
				relativePath,
				saving,
				workspaceId,
				worktreeId,
			],
		);

		const handleSave = useCallback(async (): Promise<boolean> => {
			if (load.kind !== "editable") return false;
			const latest = editorRef.current?.getValue() ?? buffer;
			if (sameEditorText(latest, pristineContent)) return false;
			return runSave(pristineMtimeMs, latest);
		}, [buffer, load.kind, pristineContent, pristineMtimeMs, runSave]);

		const handleOverwrite = useCallback(async () => {
			if (!conflict) return;
			const latest = editorRef.current?.getValue() ?? buffer;
			const expected = conflict.currentMtimeMs;
			setConflict(null);
			await runSave(expected, latest);
		}, [buffer, conflict, runSave]);

		const handleReloadFromConflict = useCallback(async () => {
			setConflict(null);
			try {
				const r = await files.openForEdit(
					workspaceId,
					worktreeId,
					relativePath,
				);
				if (r.ok) {
					setPristineContent(r.content);
					setPristineMtimeMs(r.mtimeMs);
					setBuffer(r.content);
					showInEditor(editorRef.current, r.content);
					setStatus({ kind: "saved", message: "Reloaded from disk" });
				} else {
					setStatus({
						kind: "error",
						message: describeOpenForEditReason(r.reason),
					});
				}
			} catch {
				setStatus({
					kind: "error",
					message: "Reload failed: unexpected error",
				});
			}
		}, [relativePath, workspaceId, worktreeId]);

		const handleDiscard = useCallback(() => {
			setBuffer(pristineContent);
			showInEditor(editorRef.current, pristineContent);
		}, [pristineContent]);

		// Reads Monaco itself: a close key pressed right after typing can arrive
		// before React has rendered the last onChange into `buffer`.
		const isDirty = useCallback(() => {
			if (load.kind !== "editable") return false;
			return !sameEditorText(
				editorRef.current?.getValue() ?? buffer,
				pristineContent,
			);
		}, [buffer, load.kind, pristineContent]);

		// Reads the open file again on a refresh, and before a reveal that is newer
		// than the shown text: an agent may have rewritten the file since.
		const latestRef = useRef({ identity, isDirty, load, pristineContent });
		latestRef.current = { identity, isDirty, load, pristineContent };
		const reloadKeyRef = useRef(reloadKey);
		useEffect(() => {
			const refreshed = reloadKeyRef.current !== reloadKey;
			reloadKeyRef.current = reloadKey;
			if (!refreshed && !revealWaitsForRead) return;
			if (loadedIdentity !== identity) return;
			const startedAt = Date.now();
			if (latestRef.current.isDirty()) {
				setReadAt(startedAt);
				return;
			}
			let cancelled = false;
			void (async () => {
				try {
					if (latestRef.current.load.kind === "editable") {
						const r = await files.openForEdit(
							workspaceId,
							worktreeId,
							relativePath,
						);
						if (cancelled) return;
						if (r.ok && !latestRef.current.isDirty()) {
							if (r.content !== latestRef.current.pristineContent) {
								setPristineContent(r.content);
								setBuffer(r.content);
								showInEditor(editorRef.current, r.content);
								setLoad((prev) =>
									prev.kind === "editable"
										? { ...prev, content: r.content, mtimeMs: r.mtimeMs }
										: prev,
								);
							}
							setPristineMtimeMs(r.mtimeMs);
						}
					} else {
						const r = await files.read(workspaceId, worktreeId, relativePath);
						if (cancelled) return;
						if (r.ok) {
							setLoad((prev) =>
								prev.kind === "readonly" && prev.content !== r.view.content
									? { ...prev, content: r.view.content }
									: prev,
							);
						}
					}
				} catch {
					// The shown text stays; the next refresh tries again.
				}
				if (!cancelled) setReadAt(startedAt);
			})();
			return () => {
				cancelled = true;
			};
		}, [
			reloadKey,
			revealWaitsForRead,
			loadedIdentity,
			identity,
			workspaceId,
			worktreeId,
			relativePath,
		]);

		const requestSwitch = useCallback(
			() =>
				new Promise<"proceed" | "cancel">((resolve) => {
					if (!isDirty()) {
						resolve("proceed");
						return;
					}
					// One prompt, one answer: a request made while it is open is
					// dropped, so the first asker's resolver is never replaced.
					if (switchResolverRef.current) {
						resolve("cancel");
						return;
					}
					switchResolverRef.current = resolve;
					setConfirmSwitch(true);
				}),
			[isDirty],
		);

		useImperativeHandle(ref, () => ({ requestSwitch }), [requestSwitch]);

		const followWorktree = useCallback(
			(movedIds: Record<string, string>) => {
				const movedId = movedIds[worktreeId];
				movedToRef.current = movedId
					? identityOf(workspaceId, movedId, relativePath)
					: null;
			},
			[workspaceId, worktreeId, relativePath],
		);

		// Register in the close-gate-facing registry so App can drive Save/Discard
		// for every mounted editor when the user tries to close the window.
		useEffect(() => {
			return registerInlineEditor(
				{ workspaceId, worktreeId, relativePath },
				{ requestSwitch, isDirty, followWorktree },
			);
		}, [
			workspaceId,
			worktreeId,
			relativePath,
			requestSwitch,
			isDirty,
			followWorktree,
		]);

		const answerSwitch = useCallback((answer: "proceed" | "cancel") => {
			// Whoever asked may go on only if no dialog is open.
			flushSync(() => setConfirmSwitch(false));
			switchResolverRef.current?.(answer);
			switchResolverRef.current = null;
		}, []);

		const handleSwitchSave = useCallback(async () => {
			answerSwitch((await handleSave()) ? "proceed" : "cancel");
		}, [answerSwitch, handleSave]);

		const handleSwitchDiscard = useCallback(() => {
			handleDiscard();
			answerSwitch("proceed");
		}, [answerSwitch, handleDiscard]);

		const handleSwitchCancel = useCallback(
			() => answerSwitch("cancel"),
			[answerSwitch],
		);

		const onKeyDown = useCallback<React.KeyboardEventHandler<HTMLDivElement>>(
			(e) => {
				const meta = e.metaKey || e.ctrlKey;
				if (!meta) return;
				if (e.key.toLowerCase() === "s") {
					e.preventDefault();
					e.stopPropagation();
					if (load.kind === "editable") void handleSave();
				}
			},
			[handleSave, load.kind],
		);

		// Auto-clear status after 3s.
		useEffect(() => {
			if (!status) return;
			const id = setTimeout(() => setStatus(null), 3000);
			return () => clearTimeout(id);
		}, [status]);

		if (load.kind === "loading") {
			return <FileLoadingState path={relativePath} />;
		}

		if (load.kind === "error") {
			if (load.reason === "not-found") {
				return (
					<FileNotFoundState
						path={relativePath}
						onSearchFiles={onSearchFiles}
						onClose={onClose}
					/>
				);
			}
			return (
				<div
					className="shell-viewer"
					data-testid="inline-editor-error"
					data-reason={load.reason}
				>
					<div className="shell-viewer__header">
						<div className="shell-viewer__title">{relativePath}</div>
					</div>
					<p className="shell-error">{load.message}</p>
				</div>
			);
		}

		const readOnly = load.kind !== "editable";
		// The wrapper replaces the whole model whenever this prop changes, so typed
		// text is never fed back through it: a render one keystroke behind would
		// overwrite the newer text and move the cursor to the end.
		const value = load.content;
		const language = load.language;

		return (
			<div
				className="shell-viewer shell-inline-editor"
				data-testid="inline-editor"
				data-readonly={readOnly ? "true" : "false"}
				onKeyDownCapture={onKeyDown}
			>
				<div className="shell-viewer__header">
					<div className="shell-viewer__title">{relativePath}</div>
					{readOnly && (
						<span className="shell-inline-editor__readonly-chip">
							read-only
						</span>
					)}
					{status && (
						<span
							className={`shell-inline-editor__status shell-inline-editor__status--${status.kind}`}
							role="status"
						>
							{status.message}
						</span>
					)}
				</div>
				<Editor
					height="100%"
					language={language}
					theme={monacoTheme}
					value={value}
					onChange={(v) => {
						if (!readOnly) setBuffer(v ?? "");
					}}
					onMount={handleMount}
					options={{ ...MONACO_OPTIONS, readOnly }}
				/>
				{dirty && (
					<div className="shell-inline-editor__bar-slot">
						<EditorDirtyBar
							onSave={() => void handleSave()}
							onDiscard={handleDiscard}
							currentLength={buffer.length}
							pristineLength={pristineContent.length}
						/>
					</div>
				)}
				<SaveConflictDialog
					open={conflict !== null}
					onReload={() => void handleReloadFromConflict()}
					onOverwrite={() => void handleOverwrite()}
					onCancel={() => setConflict(null)}
				/>
				<ConfirmCloseDialog
					open={confirmSwitch}
					onSave={() => void handleSwitchSave()}
					onDiscard={handleSwitchDiscard}
					onCancel={handleSwitchCancel}
				/>
			</div>
		);
	},
);
