import type { LegalDocument } from "./types";

export const terms: LegalDocument = {
	title: "Terms of Service",
	titleKey: "auth.terms.service",
	titleDefault: "Terms of Service",
	status: "draft",
	text: {
		de: [
			{
				heading: "1. Geltungsbereich",
				body: [
					"Diese Nutzungsbedingungen gelten für alle Personen, die offdot.time mit einem Benutzerkonto nutzen. Anbieter ist die offdot. GmbH, Bismarckstraße 9, 91054 Erlangen.",
					"Der Vertrag über die Bereitstellung von offdot.time besteht mit Ihrer Organisation, in der Regel Ihrem Arbeitgeber. Dafür gelten die Allgemeinen Geschäftsbedingungen (AGB). Bei Widersprüchen gehen die AGB und individuelle Vereinbarungen mit Ihrer Organisation vor.",
				],
			},
			{
				heading: "2. Benutzerkonto",
				body: [
					"Ihre Organisation entscheidet, wer Zugang erhält und welche Rechte ein Konto hat. Für Ihr Konto gilt:",
					{
						list: [
							"Geben Sie zutreffende Daten an und halten Sie sie aktuell.",
							"Halten Sie Ihre Zugangsdaten geheim und geben Sie Ihr Konto nicht weiter.",
							"Melden Sie Ihrer Organisation unverzüglich, wenn Sie einen Missbrauch Ihres Kontos vermuten.",
						],
					},
				],
			},
			{
				heading: "3. Zulässige Nutzung",
				body: [
					"Nutzen Sie offdot.time nur für die Zwecke, für die Ihre Organisation es bereitstellt. Nicht erlaubt ist insbesondere:",
					{
						list: [
							"gegen geltendes Recht oder Rechte Dritter zu verstoßen,",
							"bewusst falsche Zeiten oder Nachweise zu erfassen,",
							"auf Daten zuzugreifen, für die Sie keine Berechtigung haben,",
							"Schadcode zu übertragen oder Sicherheit und Betrieb von offdot.time zu beeinträchtigen.",
						],
					},
				],
			},
			{
				heading: "4. Ihre Inhalte",
				body: [
					"Daten und Dateien, die Sie erfassen, verarbeiten wir im Auftrag Ihrer Organisation. Fragen zu Einträgen, Korrekturen oder zur Löschung richten Sie bitte zuerst an Ihre Organisation.",
				],
			},
			{
				heading: "5. Verfügbarkeit und Änderungen am Dienst",
				body: [
					"Wir entwickeln offdot.time laufend weiter. Funktionen können sich ändern, und Wartungen können die Nutzung vorübergehend einschränken. Zusagen zur Verfügbarkeit bestehen nur gegenüber Ihrer Organisation.",
				],
			},
			{
				heading: "6. Sperrung und Ende des Zugangs",
				body: [
					"Ihr Zugang endet, wenn Ihre Organisation ihn entzieht oder ihr Vertrag mit uns endet. Bei einem schwerwiegenden Verstoß gegen diese Bedingungen oder bei einer Gefahr für die Sicherheit können wir ein Konto sperren. Wir berücksichtigen dabei Ihre berechtigten Interessen.",
				],
			},
			{
				heading: "7. Haftung",
				body: [
					"Wir haften unbeschränkt bei Vorsatz und grober Fahrlässigkeit, bei Verletzung von Leben, Körper oder Gesundheit und nach dem Produkthaftungsgesetz. Bei einfacher Fahrlässigkeit haften wir nur für die Verletzung wesentlicher Vertragspflichten, begrenzt auf den vorhersehbaren, vertragstypischen Schaden.",
				],
			},
			{
				heading: "8. Änderungen dieser Bedingungen",
				body: [
					"[Verfahren für Änderungen festlegen, zum Beispiel Ankündigungsfrist und Form der Zustimmung.]",
				],
			},
			{
				heading: "9. Schlussbestimmungen und Kontakt",
				body: [
					"Es gilt deutsches Recht. Zwingende Verbraucherschutzvorschriften bleiben unberührt.",
					"Kontakt: hello@time.offdot.eu",
					"Stand: [Datum]",
				],
			},
		],
		en: [
			{
				heading: "1. Scope",
				body: [
					"These terms apply to everyone who uses offdot.time with a user account. The provider is offdot. GmbH, Bismarckstraße 9, 91054 Erlangen, Germany.",
					"The contract for providing offdot.time is with your organization, usually your employer, and is governed by our General Terms and Conditions. If they conflict with these terms, the General Terms and Conditions and individual agreements with your organization take precedence.",
				],
			},
			{
				heading: "2. User account",
				body: [
					"Your organization decides who gets access and which permissions an account has. For your account:",
					{
						list: [
							"Provide accurate information and keep it up to date.",
							"Keep your sign-in details secret and do not share your account.",
							"Tell your organization immediately if you suspect that your account is being misused.",
						],
					},
				],
			},
			{
				heading: "3. Acceptable use",
				body: [
					"Use offdot.time only for the purposes your organization provides it for. In particular, you must not:",
					{
						list: [
							"break applicable law or violate the rights of others,",
							"knowingly record false times or evidence,",
							"access data you are not authorized to see,",
							"transmit malicious code or impair the security or operation of offdot.time.",
						],
					},
				],
			},
			{
				heading: "4. Your content",
				body: [
					"We process the data and files you enter on behalf of your organization. Please contact your organization first with questions about entries, corrections or deletion.",
				],
			},
			{
				heading: "5. Availability and changes to the service",
				body: [
					"We keep developing offdot.time. Features can change, and maintenance can temporarily limit its use. Commitments on availability exist only towards your organization.",
				],
			},
			{
				heading: "6. Suspension and end of access",
				body: [
					"Your access ends when your organization removes it or when its contract with us ends. We can suspend an account in case of a serious breach of these terms or a security risk. We take your legitimate interests into account when we do so.",
				],
			},
			{
				heading: "7. Liability",
				body: [
					"We are liable without limitation for intent and gross negligence, for injury to life, body or health, and under the German Product Liability Act. For simple negligence we are liable only for the breach of essential contractual obligations, limited to the foreseeable damage typical for this type of contract.",
				],
			},
			{
				heading: "8. Changes to these terms",
				body: [
					"[Define the procedure for changes, such as the notice period and the form of consent.]",
				],
			},
			{
				heading: "9. Final provisions and contact",
				body: [
					"German law applies. Mandatory consumer protection rules remain unaffected.",
					"Contact: hello@time.offdot.eu",
					"Last updated: [date]",
				],
			},
		],
	},
};
