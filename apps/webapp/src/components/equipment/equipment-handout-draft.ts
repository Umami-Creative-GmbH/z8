import {
	DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX,
	type EquipmentAccessory,
	type EquipmentCondition,
	type EquipmentHandoutLineInput,
	type EquipmentView,
} from "@/lib/organization/equipment/contracts";
import {
	type AccessoryDraft,
	checkedAccessories,
	issueAccessoryDrafts,
} from "./equipment-accessory-checklist";

/**
 * The equipment handout draft (#2174, #2181): client state only. It reserves
 * nothing and is never saved; the server checks every line again when it is
 * confirmed.
 */

/** "type" follows each line's type default. */
export type HandoutReturnChoice = "type" | "required" | "keep";

/** What one line hands over when it does not use the handout defaults. */
export interface HandoutLineTerms {
	condition: EquipmentCondition;
	returnRequired: boolean;
	explicitDeadline: string;
	notes: string;
}

export interface HandoutLineDraft {
	/** Stable within the draft; several quantity or inline new-item lines may share a type. */
	key: string;
	kind: "individual" | "new_individual" | "quantity";
	/** The item's, registration type's, or quantity type's id. Revisions are read when confirming. */
	equipmentId: string;
	quantity: string;
	/** Inline new-item lines (#2181, #2182): opt-in server-generated identifier vs. manual entry. */
	generateIdentifier?: boolean;
	identifier?: string;
	serialNumber?: string;
	usableUntilDate?: string;
	accessories: AccessoryDraft[];
	useDefaults: boolean;
	own: HandoutLineTerms;
}

export interface HandoutDefaults {
	condition: EquipmentCondition;
	returnChoice: HandoutReturnChoice;
	explicitDeadline: string;
	notes: string;
}

export interface HandoutDraft {
	employeeId: string;
	handoutDate: string;
	defaults: HandoutDefaults;
	lines: HandoutLineDraft[];
}

export const handoutDefaults: HandoutDefaults = {
	condition: "good",
	returnChoice: "type",
	explicitDeadline: "",
	notes: "",
};

export type HandoutCandidate =
	| { kind: "individual"; item: EquipmentView["availableItems"][number] }
	| { kind: "new_individual"; type: EquipmentView["registrationTypes"][number] }
	| { kind: "quantity"; type: EquipmentView["availableQuantityTypes"][number] };

/** The draft line's equipment as the current read offers it, if it is still available. */
export function handoutCandidate(
	data: EquipmentView,
	line: Pick<HandoutLineDraft, "kind" | "equipmentId">,
) {
	if (line.kind === "individual") {
		const item = data.availableItems.find((candidate) => candidate.id === line.equipmentId);
		return item ? ({ kind: "individual", item } as const) : undefined;
	}
	if (line.kind === "new_individual") {
		const type = data.registrationTypes.find((candidate) => candidate.id === line.equipmentId);
		return type ? ({ kind: "new_individual", type } as const) : undefined;
	}
	const type = data.availableQuantityTypes.find((candidate) => candidate.id === line.equipmentId);
	return type ? ({ kind: "quantity", type } as const) : undefined;
}

/** The item's or the type's own record. */
const candidateRecord = (candidate: HandoutCandidate) =>
	candidate.kind === "individual" ? candidate.item : candidate.type;

/** The item's or the type's id. */
export const candidateId = (candidate: HandoutCandidate) => candidateRecord(candidate).id;

/** A key unique across items and types. */
export const candidateKey = (candidate: HandoutCandidate) =>
	candidate.kind === "individual"
		? `item:${candidate.item.id}`
		: candidate.kind === "new_individual"
			? `new:${candidate.type.id}`
			: `type:${candidate.type.id}`;

/** The item's identifier or the type's name. */
export const candidateName = (candidate: HandoutCandidate) =>
	candidate.kind === "individual" ? candidate.item.identifier : candidate.type.name;

export const candidatePhoto = (candidate: HandoutCandidate) => candidateRecord(candidate).photo;

/** The accessories an item or individual registration type lists; a quantity type has none. */
export const candidateAccessories = (candidate: HandoutCandidate) =>
	candidate.kind === "individual"
		? candidate.item.accessories
		: candidate.kind === "new_individual"
			? candidate.type.accessories
			: [];

/** An item identifier is a code, never translated by the browser; a type name may be. */
export const candidateTranslate = (candidate: HandoutCandidate | undefined) =>
	candidate?.kind === "individual" ? ("no" as const) : undefined;

export function candidateLabel(candidate: HandoutCandidate) {
	return candidate.kind === "individual"
		? `${candidate.item.identifier} · ${candidate.item.typeName}`
		: candidate.type.name;
}

const defaultReturnRequired = (candidate: HandoutCandidate) =>
	candidateRecord(candidate).defaultReturnRequired;

/** The terms a line hands over with: its own, or the handout defaults resolved for its type. */
export function resolvedLineTerms(
	defaults: HandoutDefaults,
	line: HandoutLineDraft,
	candidate: HandoutCandidate,
): HandoutLineTerms {
	if (!line.useDefaults) return line.own;
	const returnRequired =
		defaults.returnChoice === "type"
			? defaultReturnRequired(candidate)
			: defaults.returnChoice === "required";
	return {
		condition: defaults.condition,
		returnRequired,
		explicitDeadline: returnRequired ? defaults.explicitDeadline : "",
		notes: defaults.notes,
	};
}

/** A new line for `candidate`, using the defaults, with its accessories unticked. */
export function newHandoutLine(
	candidate: HandoutCandidate,
	defaults: HandoutDefaults,
	key: string,
): HandoutLineDraft {
	const line: HandoutLineDraft = {
		key,
		kind: candidate.kind,
		equipmentId: candidateId(candidate),
		quantity: "1",
		...(candidate.kind === "new_individual"
			? {
					generateIdentifier: false,
					identifier: "",
					serialNumber: "",
					usableUntilDate: "",
				}
			: {}),
		accessories: issueAccessoryDrafts(candidateAccessories(candidate)),
		useDefaults: true,
		own: { condition: "good", returnRequired: true, explicitDeadline: "", notes: "" },
	};
	return { ...line, own: resolvedLineTerms(defaults, line, candidate) };
}

/** A blank inline new-item line (#2181) ready for the officer to pick an individual type. */
export function newInlineHandoutLine(defaults: HandoutDefaults, key: string): HandoutLineDraft {
	const returnRequired = defaults.returnChoice !== "keep";
	return {
		key,
		kind: "new_individual",
		equipmentId: "",
		quantity: "1",
		generateIdentifier: false,
		identifier: "",
		serialNumber: "",
		usableUntilDate: "",
		accessories: [],
		useDefaults: true,
		own: {
			condition: defaults.condition,
			returnRequired,
			explicitDeadline: returnRequired ? defaults.explicitDeadline : "",
			notes: defaults.notes,
		},
	};
}

/**
 * The `issue_handout` lines: every default resolved onto each line, and the
 * revisions the current read shows. `undefined` while a line's equipment is no
 * longer offered.
 */
export function resolveHandoutLines(
	data: EquipmentView,
	draft: Pick<HandoutDraft, "defaults" | "lines">,
): EquipmentHandoutLineInput[] | undefined {
	const lines: EquipmentHandoutLineInput[] = [];
	for (const line of draft.lines) {
		const candidate = handoutCandidate(data, line);
		if (!candidate) return undefined;
		const terms = resolvedLineTerms(draft.defaults, line, candidate);
		const common = {
			condition: terms.condition,
			returnRequired: terms.returnRequired,
			explicitDeadline:
				terms.returnRequired && terms.explicitDeadline ? terms.explicitDeadline : null,
			notes: terms.notes,
		};
		if (candidate.kind === "individual") {
			lines.push({
				kind: "individual",
				itemId: candidate.item.id,
				expectedRevision: candidate.item.revision,
				...common,
				accessories: checkedAccessories(line.accessories).map(({ key, quantity }) => ({
					name: key,
					quantity,
				})),
			});
		} else if (candidate.kind === "new_individual") {
			const serialNumber = line.serialNumber?.trim();
			const usableUntilDate = line.usableUntilDate?.trim();
			const accessories = checkedAccessories(line.accessories).map(({ key, quantity }) => ({
				name: key,
				quantity,
			}));
			lines.push({
				kind: "new_individual",
				typeId: candidate.type.id,
				...(line.generateIdentifier
					? { identifierMode: "generate" as const }
					: { identifier: (line.identifier ?? "").trim() }),
				...(serialNumber ? { serialNumber } : {}),
				...(usableUntilDate ? { usableUntilDate } : {}),
				...common,
				...(accessories.length ? { accessories } : {}),
			});
		} else {
			lines.push({
				kind: "quantity",
				typeId: candidate.type.id,
				expectedTypeRevision: candidate.type.revision,
				quantity: Number(line.quantity),
				...common,
			});
		}
	}
	return lines;
}

/** 0 an exact identifier or name, 1 a prefix, 2 anywhere in the label, else no match. */
function matchRank(candidate: HandoutCandidate, needle: string) {
	const name = candidateName(candidate).toLowerCase();
	const label = candidateLabel(candidate).toLowerCase();
	if (name === needle) return 0;
	if (name.startsWith(needle) || label.startsWith(needle)) return 1;
	return label.includes(needle) ? 2 : undefined;
}

function ranked<Candidate extends HandoutCandidate>(candidates: Candidate[], needle: string) {
	return candidates
		.map((candidate, order) => ({ candidate, order, rank: matchRank(candidate, needle) }))
		.filter((match) => match.rank !== undefined)
		.sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0) || a.order - b.order)
		.map((match) => match.candidate);
}

/**
 * Available equipment matching `query`, best matches first, in two groups so a
 * quantity type is never crowded out by many matching items. Items already on the
 * draft are left out; a quantity type may be added again.
 */
export function searchHandoutCandidates(
	data: EquipmentView,
	query: string,
	lines: readonly HandoutLineDraft[],
) {
	const needle = query.trim().toLowerCase();
	const taken = new Set(
		lines.filter((line) => line.kind === "individual").map((line) => line.equipmentId),
	);
	return {
		quantities: ranked(
			data.availableQuantityTypes.map((type) => ({ kind: "quantity", type }) as const),
			needle,
		),
		items: ranked(
			data.availableItems
				.filter((item) => !taken.has(item.id))
				.map((item) => ({ kind: "individual", item }) as const),
			needle,
		),
	};
}

/**
 * A line's accessory checklist brought in line with the item's current list (a
 * refreshed read): accessories no longer listed are dropped, counts are capped at
 * the listed quantity, newly listed ones are added unticked, and the list's order
 * and spelling apply. `undefined` when nothing changed.
 */
export function reconcileAccessories(
	drafts: readonly AccessoryDraft[],
	list: readonly EquipmentAccessory[],
): AccessoryDraft[] | undefined {
	// Case folding as the server compares accessory names, never the browser's locale.
	const byName = new Map(drafts.map((draft) => [draft.key.toLowerCase(), draft]));
	const next = list.map((accessory): AccessoryDraft => {
		const draft = byName.get(accessory.name.toLowerCase());
		if (!draft) return issueAccessoryDrafts([accessory])[0] as AccessoryDraft;
		const count = Number(draft.quantity);
		return {
			...draft,
			key: accessory.name,
			name: accessory.name,
			maximum: accessory.quantity,
			quantity:
				/^\d+$/.test(draft.quantity.trim()) && count > accessory.quantity
					? String(accessory.quantity)
					: draft.quantity,
		};
	});
	const same =
		next.length === drafts.length &&
		next.every((draft, index) => {
			const before = drafts[index];
			return (
				before?.key === draft.key &&
				before.maximum === draft.maximum &&
				before.quantity === draft.quantity
			);
		});
	return same ? undefined : next;
}

/**
 * Distinct provisional identifier previews across all generated inline lines in
 * a handout draft (#2181), keyed by `line.key`. Multiple lines resolving to the
 * same prefix (including types sharing the `EQ` fallback) advance sequentially
 * and skip identifiers already claimed by earlier manual lines or known stock.
 */
export function provisionalHandoutLinePreviews(
	data: Pick<EquipmentView, "registrationTypes" | "availableItems">,
	lines: readonly HandoutLineDraft[],
): Map<string, string> {
	const previews = new Map<string, string>();
	const typesById = new Map(data.registrationTypes.map((type) => [type.id, type]));
	const cursors = new Map<string, number>();
	const claimed = new Set(data.availableItems.map((item) => item.identifier.trim().toLowerCase()));

	for (const line of lines) {
		if (line.kind !== "new_individual") continue;
		if (!line.generateIdentifier) {
			const manual = line.identifier?.trim().toLowerCase();
			if (manual) claimed.add(manual);
			continue;
		}
		const type = typesById.get(line.equipmentId);
		if (!type?.nextIdentifierPreview) continue;
		const prefix = type.identifierPrefix ?? DEFAULT_EQUIPMENT_IDENTIFIER_PREFIX;
		const prefixDash = `${prefix}-`;
		if (!type.nextIdentifierPreview.startsWith(prefixDash)) continue;
		const suffix = type.nextIdentifierPreview.slice(prefixDash.length);
		if (!/^\d+$/.test(suffix)) continue;
		let candidateNum = cursors.get(prefix) ?? Number(suffix);
		if (!Number.isSafeInteger(candidateNum) || candidateNum < 1) continue;
		let candidate = `${prefixDash}${String(candidateNum).padStart(4, "0")}`;
		while (claimed.has(candidate.toLowerCase())) {
			candidateNum += 1;
			candidate = `${prefixDash}${String(candidateNum).padStart(4, "0")}`;
		}
		claimed.add(candidate.toLowerCase());
		cursors.set(prefix, candidateNum + 1);
		previews.set(line.key, candidate);
	}
	return previews;
}
