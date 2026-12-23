import type { Locale } from "./locales";

type StableId = string;

const detailedFeatureImages = {
	"time-clock":
		"https://images.unsplash.com/photo-1551434678-e076c223a692?w=800&q=80&auto=format&fit=crop",
	analytics:
		"https://images.unsplash.com/photo-1460925895917-afdab827c52f?w=800&q=80&auto=format&fit=crop",
	"payroll-export":
		"https://images.unsplash.com/photo-1554224155-6726b3ff858f?w=800&q=80&auto=format&fit=crop",
} as const;

const largeBannerImage =
	"https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=1400&q=80&auto=format&fit=crop";

const galleryImages = [
	"https://images.unsplash.com/photo-1497215842964-222b430dc094?w=600&q=80&auto=format&fit=crop",
	"https://images.unsplash.com/photo-1600880292203-757bb62b4baf?w=600&q=80&auto=format&fit=crop",
	"https://images.unsplash.com/photo-1557804506-669a67965ba0?w=600&q=80&auto=format&fit=crop",
];

const navConfig = {
	product: { id: "product", href: "#features" },
	features: { id: "features", href: "#detailed" },
	pricing: { id: "pricing", href: "#pricing" },
	integrations: { id: "integrations", href: "#integrations" },
	faq: { id: "faq", href: "#faq" },
} as const;

const comparisonAvailability = {
	"time-clock": { z8: true, others: true },
	"gobd-archiving": { z8: true, others: false },
	"payroll-export": { z8: true, others: true },
	"enterprise-sso": { z8: true, others: false },
	"scim-provisioning": { z8: true, others: false },
	"multi-tenant": { z8: true, others: false },
	"real-time-dashboards": { z8: true, others: true },
	"sql-report-editor": { z8: true, others: false },
} as const;

export type LandingCopy = {
	header: {
		brand: string;
		navItems: Array<{ id: StableId; href: string; label: string }>;
		loginCta: string;
		primaryCta: string;
	};
	hero: {
		title: [string, string];
		description: string;
		primaryCta: string;
		ctaNote: [string, string];
		featureLabel: string;
		features: string[];
		mockup: {
			windowTitle: string;
			company: string;
			sidebarItems: string[];
			dateLabel: string;
			activeEmployees: string;
			weekLabel: string;
			monthLabel: string;
			employees: string[];
			timeValue: string;
			status: string;
		};
	};
	logos: {
		label: string;
		items: string[];
	};
	stats: Array<{ value: string; label: string; sub: string }>;
	featuresGrid: {
		eyebrow: string;
		title: string;
		description: string;
		items: Array<{ id: StableId; title: string; desc: string }>;
	};
	detailedFeatures: {
		eyebrow: string;
		title: string;
		learnMoreCta: string;
		items: Array<{ id: StableId; tag: string; title: string; desc: string; image: string }>;
	};
	galleryImages: string[];
	largeBanner: {
		image: string;
		imageAlt: string;
		title: string;
		description: string;
	};
	pricing: {
		eyebrow: string;
		title: string;
		description: string;
		offer: {
			trial: string;
			monthly: string;
			yearly: string;
			/** The kiosk seat price (#886), shown under the seat prices. Approved landing fact. */
			kioskNote: string;
			taxNote: string;
			cta: string;
		};
	};
	comparisons: {
		eyebrow: string;
		title: string;
		featureColumn: string;
		z8Column: string;
		othersColumn: string;
		items: Array<{ id: StableId; feature: string; z8: boolean; others: boolean }>;
	};
	integrations: {
		eyebrow: string;
		title: string;
		description: string;
		items: Array<{ id: StableId; name: string; category: string }>;
	};
	howItWorks: {
		eyebrow: string;
		title: string;
		steps: Array<{ id: StableId; step: string; title: string; desc: string }>;
	};
	faqs: {
		eyebrow: string;
		title: string;
		items: Array<{ id: StableId; q: string; a: string }>;
	};
	newsletterCta: {
		title: string;
		description: string;
		emailPlaceholder: string;
		button: string;
		note: string;
	};
	finalCta: {
		eyebrow: string;
		title: string;
		description: string;
		primaryCta: string;
		secondaryCta: string;
		note: string;
	};
	footer: {
		brand: string;
		description: string;
		socialLinks: string[];
		linkGroups: Record<string, string[]>;
		copyright: string;
		legalLinks: string[];
		status: string;
	};
};

export const landingCopy: Record<Locale, LandingCopy> = {
	de: {
		header: {
			brand: "offdot.time",
			navItems: [
				{ ...navConfig.product, label: "Produkt" },
				{ ...navConfig.features, label: "Funktionen" },
				{ ...navConfig.pricing, label: "Preise" },
				{ ...navConfig.integrations, label: "Integrationen" },
				{ ...navConfig.faq, label: "FAQ" },
			],
			loginCta: "Anmelden",
			primaryCta: "Kostenlos starten",
		},
		hero: {
			title: ["Zeiterfassung.", "Endlich gelöst."],
			description:
				"Ersetzen Sie Ihre gesamte Tool-Landschaft. Stempeluhr, Lohnexport und Analyse \u2014 alles an einem Ort.",
			primaryCta: "Kostenlos starten",
			ctaNote: ["Dauerhaft kostenlos.", "Keine Kreditkarte."],
			featureLabel: "ALLES IN EINEM WERKZEUG",
			features: [
				"Stempeluhr",
				"GoBD-konform",
				"Lohnexport",
				"Multi-Tenant",
				"Enterprise-SSO",
				"Echtzeit-Analyse",
				"Dashboards",
				"Automatisierung",
				"DATEV-Export",
				"Schichtplanung",
			],
			mockup: {
				windowTitle: "offdot.time \u2014 Dashboard",
				company: "offdot. GmbH",
				sidebarItems: [
					"Dashboard",
					"Stempeluhr",
					"Mitarbeiter",
					"Berichte",
					"Lohnexport",
					"Einstellungen",
				],
				dateLabel: "Heute, 6. Februar",
				activeEmployees: "12 Mitarbeiter aktiv",
				weekLabel: "Woche",
				monthLabel: "Monat",
				employees: ["Max Müller", "Anna Schmidt", "Lukas Weber"],
				timeValue: "8h 15m",
				status: "Aktiv",
			},
		},
		logos: {
			label: "Exportiert nach",
			items: ["DATEV", "Lexware", "Personio", "SAP SuccessFactors", "Sage"],
		},
		stats: [
			{ value: "4 €", label: "pro Nutzer", sub: "im Monat, zzgl. MwSt." },
			{ value: "14 Tage", label: "kostenlos testen", sub: "ohne Kreditkarte" },
			{ value: "5", label: "Lohnexport-Ziele", sub: "DATEV bis SAP SuccessFactors" },
			{ value: "SSO", label: "SAML & OIDC", sub: "plus SCIM-Provisioning" },
		],
		featuresGrid: {
			eyebrow: "Funktionen",
			title: "Alles, was Ihr Team braucht.",
			description:
				"Sechs Kernmodule. Null Kompromisse. Jedes einzelne so gebaut, dass es allein bestehen könnte \u2014 zusammen sind sie unschlagbar.",
			items: [
				{
					id: "time-clock",
					title: "Stempeluhr",
					desc: "Ein Klick. Im Browser oder im Desktop-Widget für Windows. Sofort synchronisiert.",
				},
				{
					id: "gobd-compliance",
					title: "GoBD-konform",
					desc: "Revisionssichere Einträge. Lückenlos dokumentiert und unantastbar.",
				},
				{
					id: "payroll-export",
					title: "Lohnexport",
					desc: "Dateiexport für DATEV, Lexware und Sage. API-Anbindung an Personio und SAP SuccessFactors.",
				},
				{
					id: "multi-tenant",
					title: "Multi-Tenant",
					desc: "Mandantenfähig. Jede Organisation strikt isoliert und sicher.",
				},
				{
					id: "enterprise-sso",
					title: "Enterprise-SSO",
					desc: "SAML, OIDC, SCIM. Nahtlose Integration in Ihre IT-Infrastruktur.",
				},
				{
					id: "analytics",
					title: "Echtzeit-Analyse",
					desc: "Überstunden, Trends, Dashboards. Immer live, immer aktuell.",
				},
			],
		},
		detailedFeatures: {
			eyebrow: "Im Detail",
			title: "Gebaut für den Alltag.",
			learnMoreCta: "Mehr erfahren",
			items: [
				{
					id: "time-clock",
					tag: "Stempeluhr",
					title: "Ein Klick. Überall.",
					desc: "Ihre Mitarbeiter stempeln im Browser oder mit dem Desktop-Widget für Windows ein. Alles synchronisiert sich in Echtzeit \u2014 das Desktop-Widget speichert Stempelungen auch offline und überträgt sie, sobald die Verbindung zurück ist.",
					image: detailedFeatureImages["time-clock"],
				},
				{
					id: "analytics",
					tag: "Analyse",
					title: "Daten, die Entscheidungen treiben.",
					desc: "Überstunden-Trends, Abwesenheits-Muster, Abteilungsvergleiche. Dutzende vorgefertigte Reports plus ein SQL-Editor für Power-User. Automatischer Versand als PDF oder CSV an Stakeholder \u2014 täglich, wöchentlich oder monatlich.",
					image: detailedFeatureImages.analytics,
				},
				{
					id: "payroll-export",
					tag: "Lohnexport",
					title: "Kein Abtippen mehr.",
					desc: "Exportieren Sie die monatlichen Lohndaten als Datei für DATEV Lohn & Gehalt, Lexware oder Sage. Mit Personio und SAP SuccessFactors überträgt offdot.time die Daten per API-Anbindung. Kein Copy-Paste, keine Tippfehler.",
					image: detailedFeatureImages["payroll-export"],
				},
			],
		},
		galleryImages,
		largeBanner: {
			image: largeBannerImage,
			imageAlt: "Team collaboration",
			title: "Gebaut für Teams, die es ernst meinen.",
			description:
				"Von 3-Personen-Startups bis zu DAX-Konzernen \u2014 offdot.time skaliert mit Ihren Anforderungen.",
		},
		pricing: {
			eyebrow: "Preise",
			title: "Einfach. Transparent. Fair.",
			description:
				"Keine versteckten Kosten. Keine langen Verträge. Starten Sie kostenlos und wachsen Sie mit offdot.time.",
			offer: {
				trial: "14 Tage kostenlos - keine Kreditkarte erforderlich",
				monthly: "4 € pro Nutzer / Monat",
				yearly: "36 € pro Nutzer / Jahr",
				kioskNote: "Nur-Kiosk-Mitarbeitende: 2 € pro Monat (1,50 € jährlich)",
				taxNote: "Preise zzgl. MwSt.",
				cta: "14 Tage testen",
			},
		},
		comparisons: {
			eyebrow: "Vergleich",
			title: "offdot.time vs. herkömmliche Tools.",
			featureColumn: "Funktion",
			z8Column: "offdot.time",
			othersColumn: "Andere",
			items: [
				{
					id: "time-clock",
					feature: "Stempeluhr (Web + Desktop)",
					...comparisonAvailability["time-clock"],
				},
				{
					id: "gobd-archiving",
					feature: "GoBD-konforme Archivierung",
					...comparisonAvailability["gobd-archiving"],
				},
				{
					id: "payroll-export",
					feature: "Lohnexport",
					...comparisonAvailability["payroll-export"],
				},
				{
					id: "enterprise-sso",
					feature: "Enterprise-SSO (SAML/OIDC)",
					...comparisonAvailability["enterprise-sso"],
				},
				{
					id: "scim-provisioning",
					feature: "SCIM-Provisioning",
					...comparisonAvailability["scim-provisioning"],
				},
				{
					id: "multi-tenant",
					feature: "Multi-Tenant Architektur",
					...comparisonAvailability["multi-tenant"],
				},
				{
					id: "real-time-dashboards",
					feature: "Echtzeit-Dashboards",
					...comparisonAvailability["real-time-dashboards"],
				},
				{
					id: "sql-report-editor",
					feature: "SQL-Report-Editor",
					...comparisonAvailability["sql-report-editor"],
				},
			],
		},
		integrations: {
			eyebrow: "Integrationen",
			title: "Verbindet sich mit Ihrem Stack.",
			description: "offdot.time integriert sich nahtlos in die Tools, die Ihr Unternehmen bereits nutzt.",
			items: [
				{ id: "datev", name: "DATEV", category: "Lohn" },
				{ id: "lexware", name: "Lexware", category: "Lohn" },
				{ id: "sap-successfactors", name: "SAP SuccessFactors", category: "HR" },
				{ id: "personio", name: "Personio", category: "HR" },
				{ id: "sage", name: "Sage", category: "Lohn" },
				{ id: "microsoft-365", name: "Microsoft 365", category: "Identität" },
				{ id: "google-workspace", name: "Google Workspace", category: "Identität" },
				{ id: "okta", name: "Okta", category: "SSO" },
				{ id: "slack", name: "Slack", category: "Kommunikation" },
			],
		},
		howItWorks: {
			eyebrow: "So funktioniert's",
			title: "In 3 Schritten startklar.",
			steps: [
				{
					id: "create-account",
					step: "01",
					title: "Konto erstellen",
					desc: "Registrieren Sie sich kostenlos. Kein Vertriebsgespräch, keine Kreditkarte. In unter einer Minute.",
				},
				{
					id: "invite-team",
					step: "02",
					title: "Team einladen",
					desc: "Laden Sie Mitarbeiter per E-Mail oder SCIM ein. Abteilungen und Standorte konfigurieren.",
				},
				{
					id: "get-started",
					step: "03",
					title: "Loslegen",
					desc: "Stempeluhr aktivieren, Berichte einstellen, Lohnexport verbinden. Alles läuft.",
				},
			],
		},
		faqs: {
			eyebrow: "FAQ",
			title: "Häufig gestellte Fragen.",
			items: [
				{
					id: "setup-speed",
					q: "Wie schnell kann ich offdot.time einrichten?",
					a: "Die meisten Teams sind in unter 5 Minuten startklar. Erstellen Sie ein Konto, laden Sie Mitarbeiter per E-Mail ein \u2014 fertig. Für Enterprise-Kunden mit SSO-Integration rechnen wir mit 1\u20132 Werktagen.",
				},
				{
					id: "gobd-compliance",
					q: "Ist offdot.time wirklich GoBD-konform?",
					a: "Ja. Alle Zeiteinträge werden revisionssicher gespeichert. Nachträgliche Änderungen werden dokumentiert und sind jederzeit nachvollziehbar.",
				},
				{
					id: "payroll-integration",
					q: "Kann ich offdot.time mit meiner bestehenden Lohnsoftware verbinden?",
					a: "Ja. Für DATEV Lohn & Gehalt, Lexware und Sage erstellt offdot.time Exportdateien, die Sie in Ihre Lohnsoftware importieren. Mit Personio und SAP SuccessFactors verbindet sich offdot.time per API-Anbindung.",
				},
				{
					id: "offline-mode",
					q: "Was passiert, wenn das Internet ausfällt?",
					a: "Das offdot.time-Desktop-Widget für Windows funktioniert offline. Stempelungen werden lokal gespeichert und automatisch synchronisiert, sobald die Verbindung wiederhergestellt ist.",
				},
				{
					id: "contract-term",
					q: "Gibt es eine Mindestvertragslaufzeit?",
					a: "Nein. Alle Pläne sind monatlich kündbar. Keine versteckten Kosten, keine Langzeitverträge. Sie zahlen nur, was Sie nutzen.",
				},
			],
		},
		newsletterCta: {
			title: "Immer auf dem Laufenden.",
			description:
				"Produktupdates, Branchen-Insights und Best Practices für Zeiterfassung \u2014 direkt in Ihr Postfach. Kein Spam, jederzeit abmeldbar.",
			emailPlaceholder: "name@firma.de",
			button: "Abonnieren",
			note: "Kein Spam. Maximal 2\u00d7 pro Monat. Jederzeit abmeldbar.",
		},
		finalCta: {
			eyebrow: "Jetzt starten",
			title: "Bereit durchzustarten?",
			description:
				"Starten Sie kostenlos \u2014 keine Kreditkarte, kein Risiko. Kein Vertriebsgespräch nötig.",
			primaryCta: "Kostenlos starten",
			secondaryCta: "Demo anfragen",
			note: "Dauerhaft kostenlos für bis zu 10 Mitarbeiter · Keine Kreditkarte · DSGVO-konform",
		},
		footer: {
			brand: "offdot.time",
			description:
				"Workforce Management für moderne Unternehmen. Zeiterfassung, Lohnexport und Analyse in einem.",
			socialLinks: ["Li", "X", "GH"],
			linkGroups: {
				Produkt: ["Funktionen", "Preise", "Integrationen", "Changelog", "Roadmap"],
				Unternehmen: ["Über uns", "Karriere", "Blog", "Presse", "Partner"],
				Ressourcen: ["Hilfe-Center", "Dokumentation", "Status", "Webinare", "Tutorials"],
				Rechtliches: [
					"Datenschutz",
					"AGB",
					"Impressum",
					"Cookie-Einstellungen",
					"Auftragsverarbeitung",
				],
			},
			copyright: "© 2026 offdot. GmbH",
			legalLinks: ["Datenschutz", "AGB", "Impressum"],
			status: "Alle Systeme operativ",
		},
	},
	en: {
		header: {
			brand: "offdot.time",
			navItems: [
				{ ...navConfig.product, label: "Product" },
				{ ...navConfig.features, label: "Features" },
				{ ...navConfig.pricing, label: "Pricing" },
				{ ...navConfig.integrations, label: "Integrations" },
				{ ...navConfig.faq, label: "FAQ" },
			],
			loginCta: "Sign in",
			primaryCta: "Start for free",
		},
		hero: {
			title: ["Time tracking.", "Finally solved."],
			description:
				"Replace your entire tool stack. Time clock, payroll export, and analytics - all in one place.",
			primaryCta: "Start for free",
			ctaNote: ["Free forever.", "No credit card."],
			featureLabel: "EVERYTHING IN ONE TOOL",
			features: [
				"Time clock",
				"GoBD-compliant",
				"Payroll export",
				"Multi-tenant",
				"Enterprise SSO",
				"Real-time analytics",
				"Dashboards",
				"Automation",
				"DATEV export",
				"Shift planning",
			],
			mockup: {
				windowTitle: "offdot.time - Dashboard",
				company: "offdot. GmbH",
				sidebarItems: [
					"Dashboard",
					"Time clock",
					"Employees",
					"Reports",
					"Payroll export",
					"Settings",
				],
				dateLabel: "Today, February 6",
				activeEmployees: "12 employees active",
				weekLabel: "Week",
				monthLabel: "Month",
				employees: ["Max Miller", "Anna Schmidt", "Lukas Weber"],
				timeValue: "8h 15m",
				status: "Active",
			},
		},
		logos: {
			label: "Exports to",
			items: ["DATEV", "Lexware", "Personio", "SAP SuccessFactors", "Sage"],
		},
		stats: [
			{ value: "€4", label: "per user", sub: "per month, excl. tax" },
			{ value: "14 days", label: "free trial", sub: "no credit card" },
			{ value: "5", label: "payroll export targets", sub: "DATEV to SAP SuccessFactors" },
			{ value: "SSO", label: "SAML & OIDC", sub: "plus SCIM provisioning" },
		],
		featuresGrid: {
			eyebrow: "Features",
			title: "Everything your team needs.",
			description:
				"Six core modules. Zero compromises. Each one strong enough to stand alone - unbeatable together.",
			items: [
				{
					id: "time-clock",
					title: "Time clock",
					desc: "One click. In the browser or the Windows desktop widget. Instantly synced.",
				},
				{
					id: "gobd-compliance",
					title: "GoBD-compliant",
					desc: "Audit-proof entries. Fully documented and tamper-resistant.",
				},
				{
					id: "payroll-export",
					title: "Payroll export",
					desc: "File export for DATEV, Lexware, and Sage. API connectors for Personio and SAP SuccessFactors.",
				},
				{
					id: "multi-tenant",
					title: "Multi-tenant",
					desc: "Built for tenants. Every organization strictly isolated and secure.",
				},
				{
					id: "enterprise-sso",
					title: "Enterprise SSO",
					desc: "SAML, OIDC, SCIM. Seamless integration with your IT infrastructure.",
				},
				{
					id: "analytics",
					title: "Real-time analytics",
					desc: "Overtime, trends, dashboards. Always live, always current.",
				},
			],
		},
		detailedFeatures: {
			eyebrow: "In detail",
			title: "Built for everyday operations.",
			learnMoreCta: "Learn more",
			items: [
				{
					id: "time-clock",
					tag: "Time clock",
					title: "One click. Anywhere.",
					desc: "Your employees clock in from the browser or the Windows desktop widget. Everything syncs in real time - the desktop widget also stores clock-ins offline and sends them once the connection is back.",
					image: detailedFeatureImages["time-clock"],
				},
				{
					id: "analytics",
					tag: "Analytics",
					title: "Data that drives decisions.",
					desc: "Overtime trends, absence patterns, department comparisons. Dozens of ready-made reports plus a SQL editor for power users. Send PDFs or CSVs to stakeholders automatically - daily, weekly, or monthly.",
					image: detailedFeatureImages.analytics,
				},
				{
					id: "payroll-export",
					tag: "Payroll export",
					title: "No more retyping.",
					desc: "Export monthly payroll data as a file for DATEV Lohn & Gehalt, Lexware, or Sage. For Personio and SAP SuccessFactors, offdot.time sends the data through an API connector. No copy-paste, no typos.",
					image: detailedFeatureImages["payroll-export"],
				},
			],
		},
		galleryImages,
		largeBanner: {
			image: largeBannerImage,
			imageAlt: "Team collaboration",
			title: "Built for teams that mean business.",
			description:
				"From 3-person startups to enterprise groups - offdot.time scales with your requirements.",
		},
		pricing: {
			eyebrow: "Pricing",
			title: "Simple. Transparent. Fair.",
			description: "No hidden costs. No long contracts. Start for free and grow with offdot.time.",
			offer: {
				trial: "14 days free - no credit card required",
				monthly: "4€ per user per month",
				yearly: "36€ per user per year",
				kioskNote: "Kiosk-only staff: €2 per month (€1.50 yearly)",
				taxNote: "Prices excluding tax",
				cta: "Try 14 days",
			},
		},
		comparisons: {
			eyebrow: "Comparison",
			title: "offdot.time vs. traditional tools.",
			featureColumn: "Feature",
			z8Column: "offdot.time",
			othersColumn: "Others",
			items: [
				{
					id: "time-clock",
					feature: "Time clock (web + desktop)",
					...comparisonAvailability["time-clock"],
				},
				{
					id: "gobd-archiving",
					feature: "GoBD-compliant archiving",
					...comparisonAvailability["gobd-archiving"],
				},
				{
					id: "payroll-export",
					feature: "Payroll export",
					...comparisonAvailability["payroll-export"],
				},
				{
					id: "enterprise-sso",
					feature: "Enterprise SSO (SAML/OIDC)",
					...comparisonAvailability["enterprise-sso"],
				},
				{
					id: "scim-provisioning",
					feature: "SCIM provisioning",
					...comparisonAvailability["scim-provisioning"],
				},
				{
					id: "multi-tenant",
					feature: "Multi-tenant architecture",
					...comparisonAvailability["multi-tenant"],
				},
				{
					id: "real-time-dashboards",
					feature: "Real-time dashboards",
					...comparisonAvailability["real-time-dashboards"],
				},
				{
					id: "sql-report-editor",
					feature: "SQL report editor",
					...comparisonAvailability["sql-report-editor"],
				},
			],
		},
		integrations: {
			eyebrow: "Integrations",
			title: "Connects with your stack.",
			description: "offdot.time integrates seamlessly with the tools your company already uses.",
			items: [
				{ id: "datev", name: "DATEV", category: "Payroll" },
				{ id: "lexware", name: "Lexware", category: "Payroll" },
				{ id: "sap-successfactors", name: "SAP SuccessFactors", category: "HR" },
				{ id: "personio", name: "Personio", category: "HR" },
				{ id: "sage", name: "Sage", category: "Payroll" },
				{ id: "microsoft-365", name: "Microsoft 365", category: "Identity" },
				{ id: "google-workspace", name: "Google Workspace", category: "Identity" },
				{ id: "okta", name: "Okta", category: "SSO" },
				{ id: "slack", name: "Slack", category: "Communication" },
			],
		},
		howItWorks: {
			eyebrow: "How it works",
			title: "Ready in 3 steps.",
			steps: [
				{
					id: "create-account",
					step: "01",
					title: "Create an account",
					desc: "Sign up for free. No sales call, no credit card. In under a minute.",
				},
				{
					id: "invite-team",
					step: "02",
					title: "Invite your team",
					desc: "Invite employees by email or SCIM. Configure departments and locations.",
				},
				{
					id: "get-started",
					step: "03",
					title: "Start tracking",
					desc: "Activate the time clock, set up reports, connect payroll export. Everything runs.",
				},
			],
		},
		faqs: {
			eyebrow: "FAQ",
			title: "Frequently asked questions.",
			items: [
				{
					id: "setup-speed",
					q: "How quickly can I set up offdot.time?",
					a: "Most teams are ready in under 5 minutes. Create an account, invite employees by email - done. For enterprise customers with SSO integration, expect 1-2 business days.",
				},
				{
					id: "gobd-compliance",
					q: "Is offdot.time really GoBD-compliant?",
					a: "Yes. All time entries are stored in an audit-proof way. Later changes are documented and traceable at any time.",
				},
				{
					id: "payroll-integration",
					q: "Can I connect offdot.time to my existing payroll software?",
					a: "Yes. For DATEV Lohn & Gehalt, Lexware, and Sage, offdot.time creates export files that you import into your payroll software. offdot.time connects to Personio and SAP SuccessFactors through an API connector.",
				},
				{
					id: "offline-mode",
					q: "What happens if the internet goes down?",
					a: "The offdot.time desktop widget for Windows works offline. Clock-ins are stored locally and synced automatically as soon as the connection is restored.",
				},
				{
					id: "contract-term",
					q: "Is there a minimum contract term?",
					a: "No. All plans can be canceled monthly. No hidden costs, no long-term contracts. You only pay for what you use.",
				},
			],
		},
		newsletterCta: {
			title: "Stay up to date.",
			description:
				"Product updates, industry insights, and time tracking best practices - straight to your inbox. No spam, unsubscribe anytime.",
			emailPlaceholder: "name@company.com",
			button: "Subscribe",
			note: "No spam. Maximum 2x per month. Unsubscribe anytime.",
		},
		finalCta: {
			eyebrow: "Start now",
			title: "Ready to get started?",
			description: "Start for free - no credit card, no risk. No sales call required.",
			primaryCta: "Start for free",
			secondaryCta: "Request a demo",
			note: "Free forever for up to 10 employees · No credit card · GDPR-compliant",
		},
		footer: {
			brand: "offdot.time",
			description:
				"Workforce management for modern companies. Time tracking, payroll export, and analytics in one.",
			socialLinks: ["Li", "X", "GH"],
			linkGroups: {
				Product: ["Features", "Pricing", "Integrations", "Changelog", "Roadmap"],
				Company: ["About us", "Careers", "Blog", "Press", "Partners"],
				Resources: ["Help Center", "Documentation", "Status", "Webinars", "Tutorials"],
				Legal: ["Privacy", "Terms", "Legal notice", "Cookie settings", "Data processing agreement"],
			},
			copyright: "© 2026 offdot. GmbH",
			legalLinks: ["Privacy", "Terms", "Legal notice"],
			status: "All systems operational",
		},
	},
};
