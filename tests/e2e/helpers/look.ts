/** What an element looks like as it is painted: contrast ratios and motion. */
import type { Locator } from "@playwright/test";

export type Look = {
	/** The lowest ratio of each piece of text, by the text. */
	texts: Record<string, number>;
	/** Dots, rings and marks, by what they are. */
	marks: Record<string, number>;
	/** The CSS animations that run in it. */
	moving: string[];
};

const DOTS = [
	".shell-sidebar__row-ready-dot",
	".shell-sidebar__row-action-dot",
	".shell-sidebar__process-indicator",
	".shell-sidebar__workspace-rollup-dot",
];
const MARK = ".shell-sidebar__auto-mark";

/**
 * Reads every text, mark and animation in the element. Counts the opacity and
 * the colours of all that is behind; a background image or a shadow it does not.
 */
export function lookOf(target: Locator): Promise<Look> {
	return target.evaluate(
		(root, { dots, mark }) => {
			type Rgb = number[];
			const canvas = document
				.createElement("canvas")
				.getContext("2d", { willReadFrequently: true })!;
			const rgba = (colour: string): number[] => {
				canvas.clearRect(0, 0, 1, 1);
				canvas.fillStyle = colour;
				canvas.fillRect(0, 0, 1, 1);
				const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
				return [r!, g!, b!, a! / 255];
			};
			const over = (top: number[], under: Rgb): Rgb =>
				under.map((v, i) => top[i]! * top[3]! + v * (1 - top[3]!));
			/** The pixels where `colour` is laid on `el`, or those behind it. */
			const painted = (el: Element, colour: string | null): Rgb => {
				const chain: Element[] = [];
				for (let e: Element | null = el; e; e = e.parentElement) {
					chain.unshift(e);
				}
				const paint = (i: number, under: Rgb): Rgb => {
					const style = getComputedStyle(chain[i]!);
					const own = over(rgba(style.backgroundColor), under);
					let inner = own;
					if (i < chain.length - 1) inner = paint(i + 1, own);
					else if (colour) inner = over(rgba(colour), own);
					const opacity = Number(style.opacity);
					return inner.map((v, k) => v * opacity + under[k]! * (1 - opacity));
				};
				return paint(0, [255, 255, 255]);
			};
			const luminance = (rgb: Rgb) => {
				const [r, g, b] = rgb.map((v) => {
					const c = v / 255;
					return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
				});
				return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
			};
			const ratio = (
				el: Element,
				colour: string,
				beside: string | null = null,
			) => {
				const [light, dark] = [painted(el, colour), painted(el, beside)]
					.map(luminance)
					.sort((a, b) => b - a);
				return Math.round(((light! + 0.05) / (dark! + 0.05)) * 100) / 100;
			};

			/**
			 * Whether the signal that a row draws over its content hides a ring that
			 * ends this far outside `el`. One side alone still leaves it visible.
			 */
			const isUnderSignal = (el: Element, reach: number) => {
				const row = el.parentElement?.closest("[data-attention]");
				if (!row) return false;
				const signal = getComputedStyle(row, "::before");
				if (signal.content === "none" || signal.display === "none") {
					return false;
				}
				const width =
					parseFloat(getComputedStyle(row).borderTopWidth) +
					parseFloat(signal.paddingTop);
				const [own, outer] = [el, row].map((e) => e.getBoundingClientRect());
				const hidden = [
					own!.left - reach < outer!.left + width,
					own!.top - reach < outer!.top + width,
					own!.right + reach > outer!.right - width,
					own!.bottom + reach > outer!.bottom - width,
				];
				return hidden.filter(Boolean).length > 1;
			};

			const texts: Record<string, number> = {};
			const marks: Record<string, number> = {};
			const lowest = (of: Record<string, number>, key: string, value: number) =>
				(of[key] = Math.min(of[key] ?? Infinity, value));

			const all = [root, ...root.querySelectorAll("*")].filter((el) =>
				(el as HTMLElement).checkVisibility(),
			);
			for (const el of all) {
				const own = [...el.childNodes]
					.filter((node) => node.nodeType === Node.TEXT_NODE)
					.map((node) => node.textContent!.trim())
					.join("");
				const style = getComputedStyle(el);
				if (own) lowest(texts, own, ratio(el, style.color));
				if (el.matches(mark)) lowest(marks, "robot", ratio(el, style.color));
				if (dots.some((dot) => el.matches(dot))) {
					const hollow = rgba(style.backgroundColor)[3] === 0;
					lowest(
						marks,
						`${el.classList[0]!.replace(/^shell-sidebar__/, "")} ${el.getAttribute("data-state") ?? ""}`.trim(),
						ratio(
							el.parentElement!,
							hollow ? style.borderTopColor : style.backgroundColor,
						),
					);
				}
				const ring = getComputedStyle(el, "::before");
				if (el.matches("[data-attention]") && ring.content !== "none") {
					if (ring.display !== "none") {
						const [r, g, b, a] = rgba(ring.backgroundColor);
						const seen = `rgb(${r} ${g} ${b} / ${a! * Number(ring.opacity)})`;
						lowest(marks, "ring", ratio(el, seen));
					}
				}
				if (el === document.activeElement && style.outlineStyle !== "none") {
					// An inset ring lies on the element or on its border, any other on
					// what is around it.
					const offset = parseFloat(style.outlineOffset);
					const reach = offset + parseFloat(style.outlineWidth);
					const isOnBorder =
						offset < 0 && -reach < parseFloat(style.borderTopWidth);
					const seen = isUnderSignal(el, reach)
						? 1
						: ratio(
								offset < 0 ? el : el.parentElement!,
								style.outlineColor,
								isOnBorder ? style.borderTopColor : null,
							);
					lowest(marks, "focus", seen);
				}
			}
			return {
				texts,
				marks,
				moving: root
					.getAnimations({ subtree: true })
					.filter((animation) => animation instanceof CSSAnimation)
					.map((animation) => (animation as CSSAnimation).animationName),
			};
		},
		{ dots: DOTS, mark: MARK },
	);
}

/** Of a reading, what is under WCAG AA (text 4.5:1, marks 3:1) or moves. */
export function flawsOf({ texts, marks, moving }: Look): string[] {
	const under = (of: Record<string, number>, least: number) =>
		Object.entries(of)
			.filter(([, ratio]) => ratio < least)
			.map(([name, ratio]) => `${name} ${ratio}`);
	return [...under(texts, 4.5), ...under(marks, 3), ...moving];
}
