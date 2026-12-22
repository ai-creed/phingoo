import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";

type HastNode = {
	type: string;
	properties?: Record<string, unknown>;
	position?: { start: { line: number }; end: { line: number } };
	children?: HastNode[];
};

// Runs after rehypeHighlight so the stamped range survives the code-block rewrite.
// The preview reads these to scroll the block that holds a requested source line.
function rehypeSourceLines() {
	return (tree: HastNode) => {
		for (const child of tree.children ?? []) {
			if (child.type !== "element" || !child.position) continue;
			child.properties = {
				...child.properties,
				dataSourceStart: child.position.start.line,
				dataSourceEnd: child.position.end.line,
			};
		}
	};
}

export function MarkdownBody({ content }: { content: string }) {
	return (
		<div className="shell-md-body">
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				rehypePlugins={[rehypeHighlight, rehypeSourceLines]}
			>
				{content}
			</ReactMarkdown>
		</div>
	);
}
