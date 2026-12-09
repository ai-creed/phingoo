import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import yaml from "js-yaml";
import { describe, expect, it } from "vitest";

type Target = { artifactName?: string };
const config = yaml.load(
	readFileSync(resolve(__dirname, "../../../electron-builder.yml"), "utf8"),
) as Record<"mac" | "dmg" | "win" | "nsis", Target>;

describe("electron-builder artifact names", () => {
	// `${productName}` is "Phingoo"; `${name}` is the lowercase package name.
	// electron-builder's default names use productName, which gave the Windows
	// zips a capital P next to lowercase files for every other platform.
	it.each(["mac", "dmg", "win", "nsis"] as const)(
		"%s files use the lowercase package name and say their arch",
		(target) => {
			const name = config[target].artifactName ?? "";
			expect(name.startsWith("${name}-${version}-${arch}")).toBe(true);
			expect(name).not.toContain("${productName}");
		},
	);
});
