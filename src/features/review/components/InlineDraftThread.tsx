import { useLayoutEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";

type Props = {
	range: { startLine: number; endLine: number };
	body: string;
	/** Set by the operator's press, and taken by the field with the focus. */
	justOpened: MutableRefObject<boolean>;
	onChange: (body: string) => void;
	onSubmit: () => Promise<void> | void;
	onCancel: () => void;
	onMeasureChange: () => void;
};

export function InlineDraftThread({
	range,
	body,
	justOpened,
	onChange,
	onSubmit,
	onCancel,
	onMeasureChange,
}: Props) {
	const [submitting, setSubmitting] = useState(false);
	const fieldRef = useRef<HTMLTextAreaElement>(null);

	// Only then: a draft that comes back with its file finds the operator, or a
	// jump, somewhere else.
	useLayoutEffect(() => {
		if (!justOpened.current) return;
		justOpened.current = false;
		fieldRef.current?.focus();
	});

	useLayoutEffect(() => {
		onMeasureChange();
	}, [body, onMeasureChange]);

	const submit = async () => {
		if (submitting || body.trim().length === 0) return;
		setSubmitting(true);
		try {
			await onSubmit();
		} finally {
			setSubmitting(false);
		}
	};

	return (
		<div className="shell-inline-thread" data-state="editing" data-draft="true">
			<header className="shell-inline-thread__header">
				<span>
					New comment · L{range.startLine}
					{range.startLine !== range.endLine ? `–${range.endLine}` : ""}
				</span>
			</header>
			<textarea
				ref={fieldRef}
				className="shell-inline-thread__textarea"
				value={body}
				onChange={(e) => onChange(e.target.value)}
				placeholder="Write a comment…"
				onKeyDown={(e) => {
					if (e.key === "Enter" && !e.shiftKey) {
						e.preventDefault();
						void submit();
					} else if (e.key === "Escape") {
						e.preventDefault();
						if (
							body.trim().length === 0 ||
							window.confirm("Discard this draft comment?")
						)
							onCancel();
					}
				}}
			/>
			<div className="shell-inline-thread__actions">
				<button type="button" onClick={onCancel}>
					Cancel
				</button>
				<button
					type="button"
					disabled={submitting || body.trim().length === 0}
					onClick={() => void submit()}
				>
					Save
				</button>
			</div>
		</div>
	);
}
