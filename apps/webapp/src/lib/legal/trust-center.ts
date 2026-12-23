import type { LegalDocument } from "./types";

export const trustCenter: LegalDocument = {
	title: "Trust Center",
	titleKey: "info.trust-center",
	titleDefault: "Trust Center",
	status: "draft",
	text: {
		de: [
			{
				heading: "Hosting",
				body: [
					"offdot.time wird bei Scaleway SAS in der EU gehostet. Für selbst betriebene Installationen gelten die Angaben des jeweiligen Betreibers.",
				],
			},
			{
				heading: "Zugriffsschutz",
				body: [
					{
						list: [
							"Zwei-Faktor-Authentifizierung und Passkeys",
							"Single Sign-on für Organisationen",
							"Rollen und Berechtigungen je Organisation",
							"Verschlüsselte Übertragung per HTTPS",
						],
					},
				],
			},
			{
				heading: "Nachvollziehbarkeit",
				body: [
					"offdot.time protokolliert sicherheits- und prüfungsrelevante Aktionen in einem Audit-Log, das berechtigte Administratoren einsehen können.",
				],
			},
			{
				heading: "Datenschutz",
				body: [
					"Kunden erhalten einen Auftragsverarbeitungsvertrag (AVV) nach Art. 28 DSGVO. Die eingesetzten Dienstleister nennt die Datenschutzerklärung.",
				],
			},
			{
				heading: "Datensicherung",
				body: ["[Häufigkeit, Aufbewahrung und Wiederherstellungstests der Sicherungen angeben.]"],
			},
			{
				heading: "Zertifizierungen",
				body: ["[Vorhandene Zertifizierungen angeben oder diesen Abschnitt entfernen.]"],
			},
			{
				heading: "Sicherheitslücke melden",
				body: ["[Kontaktadresse für Sicherheitsmeldungen angeben.]"],
			},
		],
		en: [
			{
				heading: "Hosting",
				body: [
					"offdot.time is hosted by Scaleway SAS in the EU. For self-hosted installations, the information provided by their operator applies.",
				],
			},
			{
				heading: "Access protection",
				body: [
					{
						list: [
							"Two-factor authentication and passkeys",
							"Single sign-on for organizations",
							"Roles and permissions for each organization",
							"Encrypted transfer over HTTPS",
						],
					},
				],
			},
			{
				heading: "Traceability",
				body: [
					"offdot.time records security- and audit-relevant actions in an audit log that authorized administrators can view.",
				],
			},
			{
				heading: "Data protection",
				body: [
					"Customers receive a data processing agreement under Art. 28 GDPR. The privacy policy lists the service providers we use.",
				],
			},
			{
				heading: "Backups",
				body: ["[State the frequency, retention and restore tests of backups.]"],
			},
			{
				heading: "Certifications",
				body: ["[List existing certifications or remove this section.]"],
			},
			{
				heading: "Report a vulnerability",
				body: ["[State the contact address for security reports.]"],
			},
		],
	},
};
