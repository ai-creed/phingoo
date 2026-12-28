import type { EditorProps, OnMount } from "@monaco-editor/react";
import { createElement, useEffect, useRef } from "react";

/**
 * The wrapper around Monaco, as a text area. Like the real one it mounts once,
 * and a new `value` replaces the text. The line that it was made to show is in
 * `data-line`.
 */
export function fakeMonaco({ value = "", onChange, onMount }: EditorProps) {
	const ref = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		const area = ref.current!;
		const editor = {
			getValue: () => area.value,
			setValue: (text: string) => {
				area.value = text;
			},
			revealLineInCenter: (line: number) => {
				area.dataset.line = String(line);
			},
			setPosition: () => {},
			focus: () => area.focus(),
		};
		onMount?.(
			editor as unknown as Parameters<OnMount>[0],
			{} as Parameters<OnMount>[1],
		);
		// eslint-disable-next-line react-hooks/exhaustive-deps -- mounts once
	}, []);
	useEffect(() => {
		ref.current!.value = value;
	}, [value]);
	return createElement("textarea", {
		ref,
		"data-testid": "monaco",
		defaultValue: value,
		onChange: (event: { target: HTMLTextAreaElement }) =>
			onChange?.(event.target.value, {} as never),
	});
}
