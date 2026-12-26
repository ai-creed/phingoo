import type React from "react";
import type {
	AutoRunAgentView,
	AutoRunRow,
} from "../../../../shared/contracts/auto-runs";
import { formatShortAge } from "../../workspace/logic/sidebar-shell-summary";
import { formatStamp } from "../logic/ages";
import { healthOf } from "../logic/health";

export function AgentPane({
	row,
	agent,
	now,
	children,
}: {
	row: AutoRunRow;
	agent: AutoRunAgentView;
	now: number;
	children?: React.ReactNode;
}): React.ReactElement {
	const itsTurn = row.run.turn?.agent === agent.agent;
	const health = healthOf(row.run);
	let state = { word: "waiting for its turn", className: "rv-state" };
	if (!agent.alive) {
		state = { word: "session ended", className: "rv-state" };
	} else if (itsTurn) {
		state = { word: health.word, className: `rv-state hw hw--${health.key}` };
	}
	return (
		<div
			className={itsTurn ? "rv-agent turn" : "rv-agent"}
			data-turn-health={itsTurn ? health.key : undefined}
		>
			<div className="rv-agent-hd">
				<span className={`ag--${agent.agent}`}>{agent.agent}</span>
				<span className="rv-role">{agent.role}</span>
				{itsTurn && <span className="rv-turn">its turn</span>}
				<span className="spacer" />
				<span className={state.className}>
					{state.word}
					{agent.lastEntryAt !== null && (
						<span className="age">
							· last acted {formatShortAge(now - Date.parse(agent.lastEntryAt))}{" "}
							ago
						</span>
					)}
				</span>
			</div>
			<div className="rv-said">
				{/* whisper lists them newest first */}
				{agent.lastMessages.slice(0, 2).map((message, index) => (
					<div key={`${message.at}-${index}`}>
						<span className="t">{formatStamp(message.at, now)}</span>
						<span className="x">{message.text}</span>
					</div>
				))}
			</div>
			{children}
		</div>
	);
}
