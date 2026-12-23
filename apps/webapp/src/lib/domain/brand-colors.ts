import type { OrganizationBranding } from "./types";

export type BrandColors = Pick<OrganizationBranding, "primaryColor" | "accentColor">;

type Rgb = readonly [number, number, number];

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

const WHITE = "#ffffff";
/** Not the theme's #131416: the better of white and this one is at least 4.5:1 on any color. */
const NEAR_BLACK = "#050505";

/** How much brand color the soft accent backgrounds carry, and what it is mixed into. */
const LIGHT_TINT = { surface: "#ffffff", amount: 0.12 };
const DARK_TINT = { surface: "#131416", amount: 0.18 };

/** The color as lowercase `#rrggbb`, or null when it is not `#rgb` or `#rrggbb`. */
export function parseBrandColor(value: string | null | undefined): string | null {
	if (!value || !HEX_COLOR.test(value)) return null;
	const digits = value.slice(1).toLowerCase();
	return digits.length === 3 ? `#${digits.replace(/./g, "$&$&")}` : `#${digits}`;
}

function toRgb(hex: string): Rgb {
	const channel = (start: number) => Number.parseInt(hex.slice(start, start + 2), 16);
	return [channel(1), channel(3), channel(5)];
}

function tint(hex: string, { surface, amount }: { surface: string; amount: number }): string {
	const base = toRgb(surface);
	return `#${toRgb(hex)
		.map((channel, index) => Math.round(channel * amount + (base[index] ?? 0) * (1 - amount)))
		.map((channel) => channel.toString(16).padStart(2, "0"))
		.join("")}`;
}

/** WCAG 2 relative luminance. */
function luminance(hex: string): number {
	const [red, green, blue] = toRgb(hex).map((channel) => {
		const value = channel / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	}) as unknown as Rgb;
	return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

export function contrastRatio(first: string, second: string): number {
	const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a) as [
		number,
		number,
	];
	return (lighter + 0.05) / (darker + 0.05);
}

/** White or near-black, whichever reads better on the surface. */
export function readableTextOn(surface: string): string {
	return contrastRatio(WHITE, surface) >= contrastRatio(NEAR_BLACK, surface) ? WHITE : NEAR_BLACK;
}

function accentTokens(surface: string): string[] {
	const text = readableTextOn(surface);
	return [
		`--accent:${surface}`,
		`--accent-foreground:${text}`,
		`--sidebar-accent:${surface}`,
		`--sidebar-accent-foreground:${text}`,
	];
}

/**
 * Theme overrides for an organization's brand colors, or null when neither color is usable.
 * Only values from `parseBrandColor` reach the CSS, so stored text cannot inject rules. The
 * `html:root` selectors outrank `:root` and `.dark` in globals.css wherever the style sits.
 */
export function brandStylesheet(branding: BrandColors | null | undefined): string | null {
	const primary = parseBrandColor(branding?.primaryColor);
	const tintBase = parseBrandColor(branding?.accentColor) ?? primary;
	if (!tintBase) return null;

	const tokens = accentTokens(tint(tintBase, LIGHT_TINT));
	if (primary) {
		const text = readableTextOn(primary);
		tokens.push(
			`--primary:${primary}`,
			`--primary-foreground:${text}`,
			`--ring:${primary}`,
			`--chart-1:${primary}`,
			`--sidebar-primary:${primary}`,
			`--sidebar-primary-foreground:${text}`,
			`--sidebar-ring:${primary}`,
		);
	}
	const darkTokens = accentTokens(tint(tintBase, DARK_TINT));
	return `html:root{${tokens.join(";")}}html:root.dark{${darkTokens.join(";")}}`;
}
