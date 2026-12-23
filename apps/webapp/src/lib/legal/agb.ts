import type { LegalDocument } from "./types";

export const agb: LegalDocument = {
	title: "General Terms and Conditions",
	titleKey: "info.agb",
	titleDefault: "AGB",
	status: "draft",
	text: {
		de: [
			{
				heading: "1. Geltungsbereich",
				body: [
					"Diese Allgemeinen Geschäftsbedingungen (AGB) gelten für Verträge über die Nutzung der Software offdot.time zwischen der offdot. GmbH, Bismarckstraße 9, 91054 Erlangen (Anbieter) und ihren Kunden.",
					"Das Angebot richtet sich ausschließlich an Unternehmer im Sinne des § 14 BGB, juristische Personen des öffentlichen Rechts und öffentlich-rechtliche Sondervermögen. Abweichende Bedingungen des Kunden gelten nur, wenn der Anbieter ihnen in Textform zugestimmt hat.",
				],
			},
			{
				heading: "2. Leistungen",
				body: [
					"Der Anbieter stellt dem Kunden offdot.time für die Vertragsdauer über das Internet zur Nutzung bereit. Der Funktionsumfang ergibt sich aus der bei Vertragsschluss gültigen Leistungsbeschreibung: [Verweis auf die Leistungsbeschreibung].",
					"Der Anbieter schuldet keine Rechts-, Steuer- oder Lohnberatung. Für die Einhaltung arbeitsrechtlicher Pflichten bleibt der Kunde verantwortlich.",
				],
			},
			{
				heading: "3. Vertragsschluss und Testphase",
				body: [
					"[Festlegen: Wie kommt der Vertrag zustande, gibt es eine Testphase und wie endet sie?]",
				],
			},
			{
				heading: "4. Nutzungsrechte",
				body: [
					"Der Kunde erhält für die Vertragsdauer ein einfaches, nicht übertragbares Recht, offdot.time für eigene Geschäftszwecke im vereinbarten Umfang zu nutzen. Für selbst betriebene Installationen gelten stattdessen die Lizenzbedingungen der Software.",
				],
			},
			{
				heading: "5. Pflichten des Kunden",
				body: [
					{
						list: [
							"Der Kunde verwaltet Benutzerkonten und Berechtigungen und schützt die Zugangsdaten.",
							"Der Kunde stellt sicher, dass er die eingegebenen Daten verarbeiten darf, und beachtet Beteiligungsrechte des Betriebsrats.",
							"Der Kunde meldet Störungen unverzüglich und nachvollziehbar.",
						],
					},
				],
			},
			{
				heading: "6. Preise und Zahlung",
				body: [
					"Es gelten die bei Vertragsschluss vereinbarten Preise zuzüglich der gesetzlichen Umsatzsteuer.",
					"[Abrechnungszeitraum, Fälligkeit, Zahlungsarten und Preisanpassung festlegen.]",
				],
			},
			{
				heading: "7. Verfügbarkeit und Support",
				body: [
					"[Zugesagte Verfügbarkeit, Wartungsfenster, Supportzeiten und Reaktionszeiten festlegen.]",
				],
			},
			{
				heading: "8. Datenschutz",
				body: [
					"Soweit der Anbieter personenbezogene Daten im Auftrag des Kunden verarbeitet, gilt der Auftragsverarbeitungsvertrag (AVV) nach Art. 28 DSGVO.",
				],
			},
			{
				heading: "9. Mängel",
				body: [
					"Bei Mängeln gelten die gesetzlichen Vorschriften des Mietrechts. Die verschuldensunabhängige Haftung für Mängel, die bereits bei Vertragsschluss vorhanden waren (§ 536a Abs. 1 Alt. 1 BGB), ist ausgeschlossen.",
				],
			},
			{
				heading: "10. Haftung",
				body: [
					"Der Anbieter haftet unbeschränkt bei Vorsatz und grober Fahrlässigkeit, bei Verletzung von Leben, Körper oder Gesundheit, nach dem Produkthaftungsgesetz und im Umfang einer übernommenen Garantie.",
					"Bei einfacher Fahrlässigkeit haftet der Anbieter nur für die Verletzung wesentlicher Vertragspflichten, begrenzt auf den vorhersehbaren, vertragstypischen Schaden. Im Übrigen ist die Haftung ausgeschlossen.",
				],
			},
			{
				heading: "11. Laufzeit und Kündigung",
				body: [
					"[Laufzeit, Verlängerung und Kündigungsfrist festlegen.]",
					"Das Recht zur außerordentlichen Kündigung aus wichtigem Grund bleibt unberührt. Kündigungen bedürfen der Textform.",
				],
			},
			{
				heading: "12. Daten nach Vertragsende",
				body: [
					"Der Kunde kann seine Daten vor Vertragsende exportieren. Danach löscht der Anbieter sie, soweit keine gesetzlichen Aufbewahrungspflichten bestehen: [Frist festlegen].",
				],
			},
			{
				heading: "13. Schlussbestimmungen",
				body: [
					"Es gilt deutsches Recht unter Ausschluss des UN-Kaufrechts. Ist der Kunde Kaufmann, juristische Person des öffentlichen Rechts oder öffentlich-rechtliches Sondervermögen, ist Gerichtsstand der Sitz des Anbieters.",
					"Ist eine Bestimmung unwirksam, bleiben die übrigen Bestimmungen wirksam.",
					"Stand: [Datum]",
				],
			},
		],
		en: [
			{
				heading: "1. Scope",
				body: [
					"These General Terms and Conditions apply to contracts for the use of the offdot.time software between offdot. GmbH, Bismarckstraße 9, 91054 Erlangen, Germany (provider) and its customers.",
					"The offer is only for entrepreneurs within the meaning of § 14 of the German Civil Code (BGB), legal entities under public law and special funds under public law. Conflicting terms of the customer apply only if the provider has agreed to them in text form.",
					"[Please confirm: The German version is binding. This translation is for information only.]",
				],
			},
			{
				heading: "2. Services",
				body: [
					"The provider makes offdot.time available to the customer over the internet for the term of the contract. The features are defined by the service description valid when the contract is concluded: [reference to the service description].",
					"The provider does not owe legal, tax or payroll advice. The customer remains responsible for complying with employment law.",
				],
			},
			{
				heading: "3. Conclusion of contract and trial period",
				body: [
					"[Define how the contract is concluded, whether there is a trial period and how it ends.]",
				],
			},
			{
				heading: "4. Rights of use",
				body: [
					"For the term of the contract, the customer receives a non-exclusive, non-transferable right to use offdot.time for its own business purposes within the agreed scope. Self-hosted installations are governed by the software's license terms instead.",
				],
			},
			{
				heading: "5. Customer obligations",
				body: [
					{
						list: [
							"The customer manages user accounts and permissions and protects the sign-in details.",
							"The customer makes sure that it may process the data entered and respects the participation rights of the works council.",
							"The customer reports faults immediately and in a comprehensible way.",
						],
					},
				],
			},
			{
				heading: "6. Prices and payment",
				body: [
					"The prices agreed when the contract is concluded apply, plus statutory VAT.",
					"[Define the billing period, due date, payment methods and price adjustments.]",
				],
			},
			{
				heading: "7. Availability and support",
				body: [
					"[Define the committed availability, maintenance windows, support hours and response times.]",
				],
			},
			{
				heading: "8. Data protection",
				body: [
					"Where the provider processes personal data on behalf of the customer, the data processing agreement under Art. 28 GDPR applies.",
				],
			},
			{
				heading: "9. Defects",
				body: [
					"The statutory provisions of German tenancy law apply to defects. Strict liability for defects that already existed when the contract was concluded (§ 536a (1) alt. 1 BGB) is excluded.",
				],
			},
			{
				heading: "10. Liability",
				body: [
					"The provider is liable without limitation for intent and gross negligence, for injury to life, body or health, under the German Product Liability Act, and to the extent of any guarantee given.",
					"For simple negligence the provider is liable only for the breach of essential contractual obligations, limited to the foreseeable damage typical for this type of contract. Any further liability is excluded.",
				],
			},
			{
				heading: "11. Term and termination",
				body: [
					"[Define the term, renewal and notice period.]",
					"The right to terminate for good cause remains unaffected. Notice of termination must be given in text form.",
				],
			},
			{
				heading: "12. Data after the end of the contract",
				body: [
					"The customer can export its data before the contract ends. The provider then deletes the data unless statutory retention obligations apply: [define the period].",
				],
			},
			{
				heading: "13. Final provisions",
				body: [
					"German law applies, excluding the UN Convention on Contracts for the International Sale of Goods. If the customer is a merchant, a legal entity under public law or a special fund under public law, the place of jurisdiction is the provider's registered office.",
					"If a provision is invalid, the remaining provisions stay in effect.",
					"Last updated: [date]",
				],
			},
		],
	},
};
