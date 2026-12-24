import { readFileSync } from "node:fs";
import { join } from "node:path";
import postcss, { type AtRule } from "postcss";
import { describe, expect, it } from "vitest";

/**
 * CSS outside a cascade layer beats every Tailwind utility. timepicker-ui ships a global
 * `.sr-only`, which kept the skip link hidden on focus while it was imported without one (#2422).
 */

/** Tailwind and its plugin put their own rules into the right layers. */
const SELF_LAYERED_IMPORTS = ["tailwindcss", "tw-animate-css"];

const atRules: AtRule[] = [];
postcss
	.parse(readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8"))
	.walkAtRules((rule) => {
		atRules.push(rule);
	});

const layerOrder = (atRules.find((rule) => rule.name === "layer" && !rule.nodes)?.params ?? "")
	.split(",")
	.map((layer) => layer.trim());

const thirdPartyImports = atRules
	.filter((rule) => rule.name === "import")
	.map((rule) => ({
		source: /^["']([^"']+)["']/.exec(rule.params)?.[1],
		layer: /\blayer\(([^)]+)\)/.exec(rule.params)?.[1],
	}))
	.filter(({ source }) => !source || !SELF_LAYERED_IMPORTS.includes(source));

describe("globals.css cascade layers", () => {
	it("resets the legacy clip that Tailwind's not-sr-only leaves in place", () => {
		const resets = atRules
			.filter((rule) => rule.name === "layer" && rule.params === "timepicker")
			.map((rule) => rule.toString().replace(/\s+/g, " "));
		expect(resets.join()).toContain(".sr-only { clip: auto; }");
	});

	it("imports the time picker styles", () => {
		expect(thirdPartyImports.map(({ source }) => source)).toContain("timepicker-ui/main.css");
	});

	it.each(thirdPartyImports)(
		"puts $source above Tailwind's reset and below its utilities",
		({ layer }) => {
			expect(layer, "third-party CSS needs a layer").toBeDefined();
			const position = layerOrder.indexOf(layer ?? "");
			expect(position).toBeGreaterThan(layerOrder.indexOf("base"));
			expect(position).toBeLessThan(layerOrder.indexOf("utilities"));
		},
	);
});
