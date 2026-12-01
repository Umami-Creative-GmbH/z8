import type { EquipmentHandoutPdfLanguage } from "./handout-contracts";

/** The wording of the equipment handout PDF, resolved in one language. */
export type EquipmentHandoutPdfText = {
	title: string;
	organization: string;
	employee: string;
	personnelNumber: string;
	issuedBy: string;
	handoutDate: string;
	reference: string;
	recordedAt: string;
	type: string;
	identifier: string;
	serialNumber: string;
	usableUntil: string;
	quantity: string;
	condition: string;
	accessories: string;
	returnRequirement: string;
	returnDeadline: string;
	conditionGood: string;
	conditionWorn: string;
	conditionDamaged: string;
	conditionUnknown: string;
	returnRequired: string;
	keep: string;
	unknownDate: string;
	corrected: string;
	confirmation: string;
	signatureEmployee: string;
	signatureStaff: string;
	placeAndDate: string;
	timezone: string;
	linesRemoved: string;
};

type Translate = (key: string, fallback: string) => string;

/**
 * German defaults for the PDF wording, used while the German catalog has no
 * translation of a key yet, so a German PDF never falls back to English.
 */
const GERMAN: EquipmentHandoutPdfText = {
	title: "Übergabeprotokoll",
	organization: "Organisation",
	employee: "Mitarbeiter:in",
	personnelNumber: "Personalnummer",
	issuedBy: "Ausgegeben von",
	handoutDate: "Übergabedatum",
	reference: "Dokumentnummer",
	recordedAt: "Erfasst in Z8",
	type: "Art",
	identifier: "Kennung",
	serialNumber: "Seriennummer",
	usableUntil: "Nutzbar bis",
	quantity: "Menge",
	condition: "Zustand",
	accessories: "Zubehör",
	returnRequirement: "Rückgabe",
	returnDeadline: "Rückgabefrist",
	conditionGood: "Gut",
	conditionWorn: "Gebraucht",
	conditionDamaged: "Beschädigt",
	conditionUnknown: "Unbekannt",
	returnRequired: "Rückgabe erforderlich",
	keep: "Zum Verbleib",
	unknownDate: "Unbekannt",
	corrected: "später korrigiert, siehe Z8",
	confirmation:
		"Ich bestätige, die oben aufgeführten Gegenstände am Übergabedatum erhalten zu haben.",
	signatureEmployee: "Unterschrift Mitarbeiter:in",
	signatureStaff: "Unterschrift ausgebende Person",
	placeAndDate: "Ort, Datum",
	timezone: "Datumsangaben beziehen sich auf die Zeitzone der Organisation",
	linesRemoved:
		"Einzelne Positionen dieser Übergabe wurden gemäß der Aufbewahrungsrichtlinie gelöscht.",
};

/**
 * The PDF wording in `language` through `t`. Each key has a static English
 * default; a German key the catalog does not translate yet takes its German
 * default instead of the English one.
 */
export function equipmentHandoutPdfText(
	language: EquipmentHandoutPdfLanguage,
	t: Translate,
): EquipmentHandoutPdfText {
	const english: EquipmentHandoutPdfText = {
		title: t("settings.equipment.handoutPdf.title", "Equipment handout"),
		organization: t("settings.equipment.handoutPdf.organization", "Organization"),
		employee: t("settings.equipment.handoutPdf.employee", "Employee"),
		personnelNumber: t("settings.equipment.handoutPdf.personnelNumber", "Personnel number"),
		issuedBy: t("settings.equipment.handoutPdf.issuedBy", "Issued by"),
		handoutDate: t("settings.equipment.handoutPdf.handoutDate", "Handout date"),
		reference: t("settings.equipment.handoutPdf.reference", "Document reference"),
		recordedAt: t("settings.equipment.handoutPdf.recordedAt", "Recorded in Z8"),
		type: t("settings.equipment.handoutPdf.type", "Type"),
		identifier: t("settings.equipment.handoutPdf.identifier", "Identifier"),
		serialNumber: t("settings.equipment.handoutPdf.serialNumber", "Serial number"),
		usableUntil: t("settings.equipment.handoutPdf.usableUntil", "Usable until"),
		quantity: t("settings.equipment.handoutPdf.quantity", "Qty"),
		condition: t("settings.equipment.handoutPdf.condition", "Condition"),
		accessories: t("settings.equipment.handoutPdf.accessories", "Accessories"),
		returnRequirement: t("settings.equipment.handoutPdf.returnRequirement", "Return"),
		returnDeadline: t("settings.equipment.handoutPdf.returnDeadline", "Return deadline"),
		conditionGood: t("settings.equipment.handoutPdf.conditionGood", "Good"),
		conditionWorn: t("settings.equipment.handoutPdf.conditionWorn", "Worn"),
		conditionDamaged: t("settings.equipment.handoutPdf.conditionDamaged", "Damaged"),
		conditionUnknown: t("settings.equipment.handoutPdf.conditionUnknown", "Unknown"),
		returnRequired: t("settings.equipment.handoutPdf.returnRequired", "Return required"),
		keep: t("settings.equipment.handoutPdf.keep", "Keep"),
		unknownDate: t("settings.equipment.handoutPdf.unknownDate", "Unknown"),
		corrected: t("settings.equipment.handoutPdf.corrected", "corrected later, see Z8"),
		confirmation: t(
			"settings.equipment.handoutPdf.confirmation",
			"I confirm that I received the equipment listed above on the handout date.",
		),
		signatureEmployee: t("settings.equipment.handoutPdf.signatureEmployee", "Signature employee"),
		signatureStaff: t("settings.equipment.handoutPdf.signatureStaff", "Signature staff member"),
		placeAndDate: t("settings.equipment.handoutPdf.placeAndDate", "Place, date"),
		timezone: t(
			"settings.equipment.handoutPdf.timezone",
			"Dates refer to the organization's timezone",
		),
		linesRemoved: t(
			"settings.equipment.handoutPdf.linesRemoved",
			"Some lines of this handout were removed under the record retention policy.",
		),
	};
	if (language === "en") return english;
	const untranslated = equipmentHandoutPdfText("en", (_key, fallback) => fallback);
	return Object.fromEntries(
		Object.entries(english).map(([field, value]) => {
			const key = field as keyof EquipmentHandoutPdfText;
			return [key, value === untranslated[key] ? GERMAN[key] : value];
		}),
	) as EquipmentHandoutPdfText;
}

/** The static default wording, without any catalog. */
export function equipmentHandoutPdfDefaultText(language: EquipmentHandoutPdfLanguage) {
	return equipmentHandoutPdfText(language, (_key, fallback) => fallback);
}
