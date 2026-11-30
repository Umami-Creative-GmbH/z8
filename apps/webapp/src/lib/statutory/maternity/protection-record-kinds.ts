/**
 * Maternity protection record vocabulary (#2058). Client-safe: no server imports.
 *
 * A record is either a limits period (§§ 4–6 MuSchG apply; #2117 onwards) or a work-ban period.
 * A work-ban period is mandatory (§ 3 Abs. 2, a total § 16 ban) or waivable (§ 3 Abs. 1, 5; the
 * employee may declare willingness, #2116). Org admins record all of them.
 */
export const maternityProtectionRecordKinds = ["work_ban", "limits_period"] as const;
export type MaternityProtectionRecordKind = (typeof maternityProtectionRecordKinds)[number];

export const maternityWorkBanKinds = ["mandatory", "waivable"] as const;
export type MaternityWorkBanKind = (typeof maternityWorkBanKinds)[number];

/** Willingness to work in a waivable work-ban period is declared and revoked (#2116). */
export const maternityWillingnessEventKinds = ["declaration", "revocation"] as const;
export type MaternityWillingnessEventKind = (typeof maternityWillingnessEventKinds)[number];

/** How Z8 knows: the employee declared it in Z8, or an org admin attested it. */
export const maternityWillingnessProvenances = [
	"employee_declaration",
	"org_admin_attestation",
] as const;
export type MaternityWillingnessProvenance = (typeof maternityWillingnessProvenances)[number];

/** The authority's decisions that end the evening exception (§ 28, #2119). */
export const maternityEveningEndingKinds = ["refusal", "provisional_prohibition"] as const;
export type MaternityEveningEndingKind = (typeof maternityEveningEndingKinds)[number];
