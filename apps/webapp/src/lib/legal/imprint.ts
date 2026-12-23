import type { LegalDocument } from "./types";

export const imprint: LegalDocument = {
	title: "Imprint",
	titleKey: "info.imprint",
	titleDefault: "Imprint",
	status: "draft",
	text: {
		de: [
			{
				heading: "Angaben gemäß § 5 DDG",
				body: ["Umami Creative GmbH", "Bismarckstraße 9", "91054 Erlangen", "Deutschland"],
			},
			{
				heading: "Vertreten durch",
				body: ["[Name der Geschäftsführung]"],
			},
			{
				heading: "Kontakt",
				body: ["E-Mail: z8@umami-creative.de", "Telefon: [Telefonnummer]"],
			},
			{
				heading: "Registereintrag",
				body: ["Registergericht: [Amtsgericht]", "Registernummer: [HRB-Nummer]"],
			},
			{
				heading: "Umsatzsteuer-ID",
				body: ["Umsatzsteuer-Identifikationsnummer gemäß § 27a Umsatzsteuergesetz: [USt-IdNr.]"],
			},
			{
				heading: "Verantwortlich für den Inhalt nach § 18 Abs. 2 MStV",
				body: ["[Name und Anschrift, falls redaktionelle Inhalte angeboten werden]"],
			},
			{
				heading: "Verbraucherstreitbeilegung",
				body: [
					"[Bitte bestätigen: Wir sind nicht bereit und nicht verpflichtet, an Streitbeilegungsverfahren vor einer Verbraucherschlichtungsstelle teilzunehmen.]",
				],
			},
		],
		en: [
			{
				heading: "Information according to § 5 DDG (German Digital Services Act)",
				body: ["Umami Creative GmbH", "Bismarckstraße 9", "91054 Erlangen", "Germany"],
			},
			{
				heading: "Represented by",
				body: ["[Name of the managing director(s)]"],
			},
			{
				heading: "Contact",
				body: ["Email: z8@umami-creative.de", "Phone: [phone number]"],
			},
			{
				heading: "Commercial register",
				body: ["Register court: [local court]", "Registration number: [HRB number]"],
			},
			{
				heading: "VAT ID",
				body: ["VAT identification number according to § 27a of the German VAT Act: [VAT ID]"],
			},
			{
				heading: "Responsible for the content according to § 18 (2) MStV",
				body: ["[Name and address, if editorial content is offered]"],
			},
			{
				heading: "Consumer dispute resolution",
				body: [
					"[Please confirm: We are neither willing nor obliged to take part in dispute resolution proceedings before a consumer arbitration board.]",
				],
			},
		],
	},
};
