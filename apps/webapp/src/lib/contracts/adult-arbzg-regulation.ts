import type { EffectiveContractOnDay, ResolvedWorkPolicyRegulation } from "./types";

/**
 * The adult ArbZG regulation in force on a resolved contract day: none without a policy, while the
 * policy has regulations disabled, or under effective `executive_exempt` terms (§ 18 Abs. 1 Nr. 1
 * ArbZG). The batch counterpart of `WorkPolicyService.getAdultArbzgPolicyAt`.
 */
export function adultArbzgRegulationOn(
	contract: EffectiveContractOnDay | undefined,
): ResolvedWorkPolicyRegulation | null {
	if (!contract || contract.arbzgScope === "executive_exempt") return null;
	const { workPolicy } = contract;
	return workPolicy?.regulationEnabled ? workPolicy.regulation : null;
}
