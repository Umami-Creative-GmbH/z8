import type {
	RefusalMessages,
	RefusalOverrides,
} from "@/lib/organization-action/action-error-message";
import type { CollectiveArrangementRefusal } from "@/lib/work-policy/collective-arrangement";

/** A § 12 ArbZG collective arrangement that may not be saved (#2125). */
const COLLECTIVE_ARRANGEMENT_REFUSALS = {
	collective_arrangement_reference_required: [
		"settings.workPolicies.collectiveArrangement.refusal.reference",
		"Enter the agreement the collective arrangement rests on.",
	],
	collective_arrangement_sector_required: [
		"settings.workPolicies.collectiveArrangement.refusal.sector",
		"Choose the sector of the collective arrangement.",
	],
	collective_arrangement_minimum_below_floor: [
		"settings.workPolicies.collectiveArrangement.refusal.belowFloor",
		"The agreed free Sundays are below what § 12 ArbZG allows in this sector.",
	],
	collective_arrangement_minimum_above_statutory: [
		"settings.workPolicies.collectiveArrangement.refusal.aboveStatutory",
		"A collective arrangement can agree on at most 15 free Sundays.",
	],
	collective_arrangement_holiday_rule_invalid: [
		"settings.workPolicies.collectiveArrangement.refusal.holidayRule",
		"Choose what replaces a worked public holiday.",
	],
	collective_arrangement_holiday_window_invalid: [
		"settings.workPolicies.collectiveArrangement.refusal.holidayWindow",
		"Enter the arrangement's own holiday window in days, or choose another holiday rule.",
	],
} as const satisfies RefusalMessages<CollectiveArrangementRefusal>;

/** A saved or duplicated work policy refused because its name is taken or its arrangement is wrong. */
export const WORK_POLICY_REFUSALS: RefusalOverrides = {
	ConflictError: ["settings.workPolicies.nameTaken", "A policy with this name already exists"],
	...COLLECTIVE_ARRANGEMENT_REFUSALS,
};

/** A saved work policy preset refused because its name is taken. */
export const WORK_POLICY_PRESET_REFUSALS: RefusalOverrides = {
	ConflictError: [
		"settings.workPolicies.presetNameTaken",
		"A preset with this name already exists",
	],
};
