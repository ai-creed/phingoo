import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { MarkdownBody } from "../../../src/features/viewer/components/MarkdownBody";

describe("MarkdownBody", () => {
	it("wraps its output in the shell-md-body root class", () => {
		const { container } = render(<MarkdownBody content="hello" />);
		const root = container.querySelector(".shell-md-body");
		expect(root).not.toBeNull();
		expect(root!.textContent).toContain("hello");
	});

	it("renders GFM tables", () => {
		const md = "| a | b |\n| --- | --- |\n| 1 | 2 |";
		const { container } = render(<MarkdownBody content={md} />);
		expect(container.querySelector(".shell-md-body table")).not.toBeNull();
	});

	it("renders GFM task-list checkboxes", () => {
		const { container } = render(<MarkdownBody content="- [ ] todo" />);
		const li = container.querySelector("li.task-list-item");
		expect(li).not.toBeNull();
		expect(li!.querySelector('input[type="checkbox"]')).not.toBeNull();
	});

	it("MarkdownBody source lines: top-level blocks carry their line range", () => {
		const md = "# Title\n\nline one\nline two\n\n- a\n- b\n";
		const { container } = render(<MarkdownBody content={md} />);
		const blocks = Array.from(
			container.querySelectorAll(".shell-md-body > [data-source-start]"),
		).map((el) => [
			el.tagName.toLowerCase(),
			el.getAttribute("data-source-start"),
			el.getAttribute("data-source-end"),
		]);
		expect(blocks).toEqual([
			["h1", "1", "1"],
			["p", "3", "4"],
			["ul", "6", "7"],
		]);
	});

	it("source lines keep a highlighted code block", () => {
		const { container } = render(
			<MarkdownBody content={"intro\n\n```js\nconst x = 1;\n```"} />,
		);
		expect(container.querySelector("pre code.hljs")).not.toBeNull();
		const pre = container.querySelector(".shell-md-body > pre");
		expect(pre?.getAttribute("data-source-start")).toBe("3");
		expect(pre?.getAttribute("data-source-end")).toBe("5");
	});

	it("applies hljs classes to fenced code", () => {
		const { container } = render(
			<MarkdownBody content={"```js\nconst x = 1;\n```"} />,
		);
		expect(container.querySelector("pre code.hljs")).not.toBeNull();
		expect(container.querySelector(".hljs-keyword")).not.toBeNull();
	});
});
