import type { LegalDocument } from "./types";

export const privacy: LegalDocument = {
	title: "Privacy Policy",
	titleKey: "auth.terms.privacy",
	titleDefault: "Privacy Policy",
	status: "draft",
	text: {
		de: [
			{
				heading: "1. Verantwortlicher",
				body: [
					"offdot. GmbH, Bismarckstraße 9, 91054 Erlangen, Deutschland",
					"E-Mail: hello@time.offdot.eu",
					"Datenschutzbeauftragte Person: [Name und Kontakt, falls benannt]",
				],
			},
			{
				heading: "2. Unsere Rolle",
				body: [
					"Für Daten, die Ihre Organisation in offdot.time verarbeitet, zum Beispiel Arbeitszeiten und Abwesenheiten, ist Ihre Organisation verantwortlich. Wir verarbeiten diese Daten in ihrem Auftrag nach Art. 28 DSGVO. Bitte wenden Sie sich dazu zuerst an Ihre Organisation.",
					"Selbst verantwortlich sind wir für den Betrieb und die Sicherheit des Dienstes, für die Vertragsabwicklung mit unseren Kunden, für die Produktanalyse und für die Nutzungsberichte der offdot.time-Installationen. [Rollenverteilung rechtlich prüfen.]",
				],
			},
			{
				heading: "3. Welche Daten wir verarbeiten",
				body: [
					{
						list: [
							"Kontodaten: Name, E-Mail-Adresse, Anmeldeverfahren und Einstellungen",
							"Sitzungs- und Protokolldaten: IP-Adresse, Browser, Zeitpunkte und sicherheitsrelevante Aktionen",
							"Beschäftigtendaten, die Ihre Organisation oder Sie erfassen: zum Beispiel Arbeitszeiten, Abwesenheiten, Dienstpläne, Reisekosten und Dokumente",
							"Standortdaten bei der Zeiterfassung, wenn Ihre Organisation dies aktiviert",
							"Vertrags- und Abrechnungsdaten der Kunden",
							"Nutzungsberichte: Jede offdot.time-Installation sendet uns einmal täglich die Domain ihrer Hauptadresse, eine zufällige Installationskennung, ihren öffentlichen Schlüssel, die angegebene Lizenzart und Gesamtzahlen, zum Beispiel aktive Benutzer und Organisationen. Benutzer- und Organisationsnamen, E-Mail-Adressen und Arbeitszeiten sind nicht enthalten. Betreiber einer eigenen Installation können die Berichte mit TELEMETRY_ENABLED=false abschalten",
						],
					},
				],
			},
			{
				heading: "4. Zwecke und Rechtsgrundlagen",
				body: [
					{
						list: [
							"Bereitstellung des Dienstes und Vertragserfüllung: Art. 6 Abs. 1 lit. b DSGVO",
							"Gesetzliche Pflichten, zum Beispiel Aufbewahrung von Rechnungen: Art. 6 Abs. 1 lit. c DSGVO",
							"Sicherheit, Fehlerbehebung und Schutz vor Missbrauch: Art. 6 Abs. 1 lit. f DSGVO",
							"Produktanalyse: [Rechtsgrundlage prüfen, siehe Abschnitt 6]",
							"Nutzungsberichte, um Installationen zu erkennen und die Einhaltung der Fair Usage Policy zu prüfen: [Rechtsgrundlage prüfen; die Domain kann bei Einzelunternehmen personenbezogen sein]",
						],
					},
				],
			},
			{
				heading: "5. Empfänger",
				body: [
					"Wir setzen folgende Dienstleister ein:",
					{
						list: [
							"Scaleway SAS, Frankreich: Hosting, Infrastruktur und E-Mail-Versand in der EU",
							"PostHog, Inc.: Produkt- und Fehleranalyse, sofern aktiviert",
							"Google Ireland Limited (Firebase Cloud Messaging): Zustellung von Push-Benachrichtigungen an die offdot.time-App, sofern Push aktiviert ist",
							"[Weitere Dienstleister prüfen, zum Beispiel für Zahlungen und Bot-Schutz]",
						],
					},
					"Hat Ihre Organisation weitere Dienste verbunden, zum Beispiel einen Kalender oder ein Chat-System, übermitteln wir Daten auch dorthin.",
				],
			},
			{
				heading: "6. Cookies und Produktanalyse",
				body: [
					"Wir setzen technisch notwendige Cookies und lokalen Speicher ein, zum Beispiel für die Anmeldung, die Sprache und die Darstellung.",
					"Für angemeldete Benutzer kann die Produktanalyse mit PostHog aktiv sein. Sie ist standardmäßig eingeschaltet und lässt sich in den persönlichen Einstellungen jederzeit abschalten. [Prüfen: Ist eine vorherige Einwilligung nach § 25 TDDDG nötig?]",
				],
			},
			{
				heading: "7. Übermittlung in Drittländer",
				body: [
					"Wir hosten offdot.time in der EU. Bei Dienstleistern mit Sitz oder Konzernmutter außerhalb der EU kann eine Übermittlung in ein Drittland stattfinden. [Grundlage je Dienstleister angeben, zum Beispiel Angemessenheitsbeschluss oder Standardvertragsklauseln.]",
				],
			},
			{
				heading: "8. Speicherdauer",
				body: [
					"Wir speichern Daten nur so lange, wie es für die genannten Zwecke nötig ist oder gesetzliche Pflichten es verlangen. Für Beschäftigtendaten bestimmt Ihre Organisation die Dauer. [Fristen für Konten, Protokolle und Sicherungen angeben.]",
					"Nutzungsberichte löschen wir nach 12 Monaten. Die aktuelle und die vorherige Domain sowie den öffentlichen Schlüssel einer Installation löschen wir 12 Monate nach ihrem letzten angenommenen Bericht. Von Installationen, die wir gesperrt haben oder deren Schlüssel wir widerrufen haben, behalten wir Kennung und öffentlichen Schlüssel. Protokolleinträge mit Kennung und Fingerabdruck des Schlüssels, aber ohne Domain, löschen wir nach 24 Monaten.",
				],
			},
			{
				heading: "9. Ihre Rechte",
				body: [
					"Sie haben das Recht auf:",
					{
						list: [
							"Auskunft (Art. 15 DSGVO)",
							"Berichtigung (Art. 16 DSGVO)",
							"Löschung (Art. 17 DSGVO)",
							"Einschränkung der Verarbeitung (Art. 18 DSGVO)",
							"Datenübertragbarkeit (Art. 20 DSGVO)",
							"Widerspruch gegen Verarbeitungen auf Grundlage berechtigter Interessen (Art. 21 DSGVO)",
							"Widerruf einer Einwilligung mit Wirkung für die Zukunft (Art. 7 Abs. 3 DSGVO)",
						],
					},
				],
			},
			{
				heading: "10. Beschwerde bei der Aufsichtsbehörde",
				body: [
					"Sie können sich bei einer Datenschutzaufsichtsbehörde beschweren. Für uns zuständig ist das Bayerische Landesamt für Datenschutzaufsicht (BayLDA), Ansbach.",
				],
			},
			{
				heading: "11. Stand",
				body: ["[Datum]"],
			},
		],
		en: [
			{
				heading: "1. Controller",
				body: [
					"offdot. GmbH, Bismarckstraße 9, 91054 Erlangen, Germany",
					"Email: hello@time.offdot.eu",
					"Data protection officer: [name and contact details, if appointed]",
				],
			},
			{
				heading: "2. Our role",
				body: [
					"Your organization is responsible for the data it processes in offdot.time, such as working hours and absences. We process this data on its behalf under Art. 28 GDPR. Please contact your organization first about this data.",
					"We are responsible ourselves for operating and securing the service, for handling contracts with our customers, for product analytics and for the usage reports of offdot.time installations. [Have this allocation of roles checked legally.]",
				],
			},
			{
				heading: "3. Data we process",
				body: [
					{
						list: [
							"Account data: name, email address, sign-in methods and settings",
							"Session and log data: IP address, browser, timestamps and security-related actions",
							"Employee data entered by your organization or by you, such as working hours, absences, schedules, travel expenses and documents",
							"Location data for time tracking, if your organization turns this on",
							"Contract and billing data of customers",
							"Usage reports: once a day, every offdot.time installation sends us the domain of its main address, a random installation ID, its public key, the stated license type and totals such as active users and organizations. Names of users and organizations, email addresses and working hours are not included. Operators of their own installation can turn the reports off with TELEMETRY_ENABLED=false",
						],
					},
				],
			},
			{
				heading: "4. Purposes and legal bases",
				body: [
					{
						list: [
							"Providing the service and performing the contract: Art. 6 (1) (b) GDPR",
							"Legal obligations, such as keeping invoices: Art. 6 (1) (c) GDPR",
							"Security, troubleshooting and protection against misuse: Art. 6 (1) (f) GDPR",
							"Product analytics: [check the legal basis, see section 6]",
							"Usage reports, to recognize installations and check compliance with the Fair Usage Policy: [check the legal basis; for a sole trader, the domain can be personal data]",
						],
					},
				],
			},
			{
				heading: "5. Recipients",
				body: [
					"We use the following service providers:",
					{
						list: [
							"Scaleway SAS, France: hosting, infrastructure and email delivery in the EU",
							"PostHog, Inc.: product and error analytics, if enabled",
							"Google Ireland Limited (Firebase Cloud Messaging): delivery of push notifications to the offdot.time app, if push is enabled",
							"[Check further providers, such as those for payments and bot protection]",
						],
					},
					"If your organization has connected other services, such as a calendar or a chat system, we also send data to them.",
				],
			},
			{
				heading: "6. Cookies and product analytics",
				body: [
					"We use technically necessary cookies and local storage, for example for sign-in, language and appearance.",
					"Product analytics with PostHog can be active for signed-in users. It is on by default and can be turned off at any time in the personal settings. [Check whether prior consent is required under § 25 TDDDG.]",
				],
			},
			{
				heading: "7. Transfers to third countries",
				body: [
					"We host offdot.time in the EU. Data may be transferred to a third country when a provider or its parent company is based outside the EU. [State the basis for each provider, such as an adequacy decision or standard contractual clauses.]",
				],
			},
			{
				heading: "8. Retention",
				body: [
					"We keep data only as long as it is needed for the purposes above or required by law. Your organization decides how long employee data is kept. [State the periods for accounts, logs and backups.]",
					"We delete usage reports after 12 months. We delete the current and previous domain and the public key of an installation 12 months after its last accepted report. For installations that we have blocked, or whose key we have revoked, we keep the ID and public key. We delete audit entries with the ID and a fingerprint of the key, but without the domain, after 24 months.",
				],
			},
			{
				heading: "9. Your rights",
				body: [
					"You have the right to:",
					{
						list: [
							"access (Art. 15 GDPR)",
							"rectification (Art. 16 GDPR)",
							"erasure (Art. 17 GDPR)",
							"restriction of processing (Art. 18 GDPR)",
							"data portability (Art. 20 GDPR)",
							"object to processing based on legitimate interests (Art. 21 GDPR)",
							"withdraw consent with effect for the future (Art. 7 (3) GDPR)",
						],
					},
				],
			},
			{
				heading: "10. Complaint to a supervisory authority",
				body: [
					"You can lodge a complaint with a data protection supervisory authority. The authority responsible for us is the Bavarian State Office for Data Protection Supervision (BayLDA), Ansbach, Germany.",
				],
			},
			{
				heading: "11. Last updated",
				body: ["[date]"],
			},
		],
	},
};
