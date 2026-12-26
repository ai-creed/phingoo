import type React from "react";
import type {
	AutoRunHistoryItem,
	AutoRunRow,
} from "../../../../shared/contracts/auto-runs";
import { useNow } from "../hooks/use-now";
import { formatStamp } from "../logic/ages";

const WORDS: Record<string, { word: string; tone?: string }> = {
	halt: { word: "halted", tone: "halt" },
	judgement_resume: { word: "resumed by the supervisor", tone: "sup" },
	operator_resume: { word: "resumed by you", tone: "you" },
	restart: { word: "restarted" },
	parked: { word: "parked", tone: "open" },
	limit_wait: { word: "waiting on a usage limit", tone: "limitw" },
	limit_resumed: { word: "usage limit wait over", tone: "limitw" },
	limit_wait_expired: { word: "usage limit wait expired", tone: "limitw" },
	limit_wait_abandoned: { word: "usage limit wait abandoned", tone: "limitw" },
};

function Item({
	item,
	max,
	now,
}: {
	item: AutoRunHistoryItem;
	max: number;
	now: number;
}): React.ReactElement {
	const { kind, reason, message, number, originName } = item;
	const { word, tone } = WORDS[kind] ?? { word: kind };
	let who: string | null = null;
	let text: string | null = null;
	if (kind === "halt") {
		text = reason ?? "whisper gives no reason.";
	} else if (kind === "judgement_resume") {
		who = `judgement resume ${number} of ${max} · ${originName}`;
		text = message;
	} else if (kind === "operator_resume") {
		who = `you · ${originName}`;
		text = message;
	}
	const parkedFor = kind === "parked" ? reason : null;
	return (
		<div className="hx">
			<div className="hx-l1">
				<span
					className={tone ? `hx-k ${tone}` : "hx-k"}
					title={parkedFor ?? undefined}
				>
					{word}
					{parkedFor !== null && ` · ${parkedFor}`}
				</span>
				<span className="spacer" />
				<span className="tm">{formatStamp(item.at, now)}</span>
			</div>
			{who !== null && <div className="hx-who">{who}</div>}
			{text !== null && <div className="hx-t">{text}</div>}
		</div>
	);
}

export function RunHistory({
	row,
	history,
}: {
	row: AutoRunRow;
	history: AutoRunHistoryItem[];
}): React.ReactElement {
	const now = useNow();
	const halts = history.filter((item) => item.kind === "halt").length;
	return (
		<>
			<div className="rv-sec-hd">halts and resumes ({halts})</div>
			<div className="rv-hist-list">
				{history.length === 0 && (
					<div className="hx-none">
						No halts so far. This run has not needed anyone.
					</div>
				)}
				{history.map((item, index) => (
					<Item
						// whisper gives the items no id, and nothing in them is focusable.
						key={index}
						item={item}
						max={row.run.maxJudgementResumes}
						now={now}
					/>
				))}
			</div>
		</>
	);
}
