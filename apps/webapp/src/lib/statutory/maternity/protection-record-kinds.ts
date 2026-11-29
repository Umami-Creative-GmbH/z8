/**
 * Maternity protection record vocabulary (#2058). Client-safe: no server imports.
 *
 * A record is either a limits period (§§ 4–6 MuSchG apply; #2117–#2120) or a work-ban period.
 * A work-ban period is mandatory (§ 3 Abs. 2, a total § 16 ban) or waivable (§ 3 Abs. 1, 5; the
 * employee may declare willingness, #2116). #2115 records mandatory work-ban periods only.
 */
export const maternityProtectionRecordKinds = ["work_ban", "limits_period"] as const;
export type MaternityProtectionRecordKind = (typeof maternityProtectionRecordKinds)[number];

export const maternityWorkBanKinds = ["mandatory", "waivable"] as const;
export type MaternityWorkBanKind = (typeof maternityWorkBanKinds)[number];

/** The work-ban kinds an org admin can record today. #2116 adds `waivable`. */
export const recordableMaternityWorkBanKinds = [
	"mandatory",
] as const satisfies readonly MaternityWorkBanKind[];
