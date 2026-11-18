const headingSelectors = ["h1", "h2", "h3", "h4", "h5", "h6"].map((selector) => ({
	selector,
	options: { uppercase: false },
}));

export async function createEditorPlainText({
	html,
	text,
}: {
	html: string;
	text: string;
}): Promise<string> {
	if (!/<h[1-6][\s>]/i.test(html)) return text;

	const { toPlainText } = await import("react-email");
	// Heading presentation must preserve case-sensitive template variable names.
	return toPlainText(html, { selectors: headingSelectors });
}
