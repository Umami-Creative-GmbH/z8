import { describe, expect, it } from "vitest";
import { brandStylesheet, contrastRatio, parseBrandColor, readableTextOn } from "./brand-colors";

function tokensOf(css: string | null, selector: string): Record<string, string> {
	const block = css?.split("}").find((rule) => rule.startsWith(`${selector}{`));
	const body = block?.slice(selector.length + 1) ?? "";
	return Object.fromEntries(body.split(";").map((entry) => entry.split(":") as [string, string]));
}

describe("parseBrandColor", () => {
	it("normalizes #rgb and #rrggbb", () => {
		expect(parseBrandColor("#AbC")).toBe("#aabbcc");
		expect(parseBrandColor("#0F62FE")).toBe("#0f62fe");
	});

	it.each([
		null,
		undefined,
		"",
		"blue",
		"#12345",
		"#12345678",
		"0f62fe",
		" #0f62fe",
		"#0f62fe\n",
		"#fff}body{display:none",
		"</style><script>alert(1)</script>",
	])("rejects %j", (value) => {
		expect(parseBrandColor(value)).toBeNull();
	});
});

describe("brandStylesheet", () => {
	it("keeps the default theme without a usable color", () => {
		expect(brandStylesheet(null)).toBeNull();
		expect(brandStylesheet({ primaryColor: null, accentColor: null })).toBeNull();
		expect(brandStylesheet({ primaryColor: "red;}", accentColor: "blue" })).toBeNull();
	});

	it("replaces every lilac token with the exact primary color and soft tints of it", () => {
		const css = brandStylesheet({ primaryColor: "#0F62FE", accentColor: null });
		const light = tokensOf(css, "html:root");
		expect(light).toEqual({
			"--accent": "#e2ecff",
			"--accent-foreground": "#050505",
			"--sidebar-accent": "#e2ecff",
			"--sidebar-accent-foreground": "#050505",
			"--primary": "#0f62fe",
			"--primary-foreground": "#ffffff",
			"--ring": "#0f62fe",
			"--chart-1": "#0f62fe",
			"--sidebar-primary": "#0f62fe",
			"--sidebar-primary-foreground": "#ffffff",
			"--sidebar-ring": "#0f62fe",
		});
		expect(tokensOf(css, "html:root.dark")).toEqual({
			"--accent": "#122240",
			"--accent-foreground": "#ffffff",
			"--sidebar-accent": "#122240",
			"--sidebar-accent-foreground": "#ffffff",
		});
	});

	it("tints from the accent color when it is set", () => {
		const css = brandStylesheet({ primaryColor: "#0f62fe", accentColor: "#ff0000" });
		expect(tokensOf(css, "html:root")["--accent"]).toBe("#ffe0e0");
		expect(tokensOf(css, "html:root")["--primary"]).toBe("#0f62fe");
	});

	it("checks the two colors independently", () => {
		const accentOnly = tokensOf(
			brandStylesheet({ primaryColor: "nope", accentColor: "#ff0000" }),
			"html:root",
		);
		expect(accentOnly["--accent"]).toBe("#ffe0e0");
		expect(accentOnly).not.toHaveProperty("--primary");

		const primaryOnly = brandStylesheet({ primaryColor: "#0f62fe", accentColor: "x}body{}" });
		expect(primaryOnly).toBe(brandStylesheet({ primaryColor: "#0f62fe", accentColor: null }));
	});
});

describe("readableTextOn", () => {
	it("uses dark text on light colors and white text on dark ones", () => {
		expect(readableTextOn("#ffe600")).toBe("#050505");
		expect(readableTextOn("#7057ff")).toBe("#ffffff");
	});

	it("reaches 4.5:1 on every color of a coarse RGB grid and on every gray", () => {
		const channel = (value: number) => value.toString(16).padStart(2, "0");
		const steps = Array.from({ length: 18 }, (_, index) => channel(index * 15));
		const grid = steps.flatMap((r) => steps.flatMap((g) => steps.map((b) => `#${r}${g}${b}`)));
		const grays = Array.from({ length: 256 }, (_, value) => `#${channel(value).repeat(3)}`);
		const worst = Math.min(
			...[...grid, ...grays].map((color) => contrastRatio(readableTextOn(color), color)),
		);
		expect(worst).toBeGreaterThanOrEqual(4.5);
	});
});
