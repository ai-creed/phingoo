import { ViewerState } from "../../review/components/ViewerState";

export type FileStateActions = {
	onSearchFiles?: () => void;
	onClose?: () => void;
};

function basenameOf(path: string): string {
	return path.split("/").pop() || path;
}

export function FileLoadingState({ path }: { path: string }) {
	return (
		<ViewerState
			title={`Loading ${basenameOf(path)}…`}
			lines={["Reading from the worktree"]}
		/>
	);
}

export function FileNotFoundState({
	path,
	onSearchFiles,
	onClose,
}: FileStateActions & { path: string }) {
	const actions = [
		onSearchFiles ? { label: "Search files ⌘P", onClick: onSearchFiles } : null,
		onClose ? { label: "Close", onClick: onClose } : null,
	].filter((action) => action !== null);
	return (
		<ViewerState
			tone="error"
			title="File not found"
			lines={[
				path,
				"It is not in this worktree. It may have been moved or deleted.",
			]}
			actions={actions}
		/>
	);
}
