import { FormatIcu } from "@tolgee/format-icu";
import { TolgeeCore } from "@tolgee/react";
import { describe, expect, it } from "vitest";
import { fieldRefusalMessage } from "./personal-details-copy";

async function translatorFor(language: string) {
	const tolgee = TolgeeCore()
		.use(FormatIcu())
		.init({ language, staticData: { [language]: {} } });
	await tolgee.run();
	return (key: string, fallback: string, params?: Record<string, string | number>) =>
		tolgee.t(key, fallback, params);
}

describe("the wording of a too long personal details field", () => {
	it("names the limit the module enforces, in the viewer's number format", async () => {
		const english = await translatorFor("en");
		expect(fieldRefusalMessage(english, "account_holder_too_long")).toBe(
			"The account holder can have at most 70 characters.",
		);
		expect(fieldRefusalMessage(english, "insurer_name_too_long")).toBe(
			"The insurer's name can have at most 120 characters.",
		);
		expect(fieldRefusalMessage(english, "reason_too_long")).toBe(
			"The note can have at most 2,000 characters.",
		);

		// Untranslated copy falls back to English, numbers still read as the viewer reads them.
		const german = await translatorFor("de");
		expect(fieldRefusalMessage(german, "reason_too_long")).toBe(
			"The note can have at most 2.000 characters.",
		);
	});
});
