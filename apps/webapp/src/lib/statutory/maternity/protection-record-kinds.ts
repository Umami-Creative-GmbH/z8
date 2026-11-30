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

/** Longest work-ban period a record may cover: a typo must not ban work for decades. */
export const MATERNITY_RECORD_MAX_DAYS = 366;
/**
 * Longest limits period, as pregnancy and breastfeeding together outlast a year, and longest validity
 * of an authority's authorization (#2121).
 */
export const MATERNITY_LIMITS_MAX_DAYS = 731;
/** Longest name of the authority. */
export const MATERNITY_AUTHORITY_MAX_LENGTH = 200;

/**
 * The grounds of § 10 ArbZG that allow work on Sundays and public holidays (§ 6 Abs. 1 Satz 2 Nr. 2
 * MuSchG, #2120): the numbers of its Abs. 1, and its Abs. 2 to 4. An org admin names one; nothing else
 * says why.
 */
export const arbzgSundayGrounds = [
	"abs_1_nr_1",
	"abs_1_nr_2",
	"abs_1_nr_3",
	"abs_1_nr_4",
	"abs_1_nr_5",
	"abs_1_nr_6",
	"abs_1_nr_7",
	"abs_1_nr_8",
	"abs_1_nr_9",
	"abs_1_nr_10",
	"abs_1_nr_11",
	"abs_1_nr_12",
	"abs_1_nr_13",
	"abs_1_nr_14",
	"abs_1_nr_15",
	"abs_1_nr_16",
	"abs_2",
	"abs_3",
	"abs_4",
] as const;
export type ArbzgSundayGround = (typeof arbzgSundayGrounds)[number];

export const isArbzgSundayGround = (value: unknown): value is ArbzgSundayGround =>
	(arbzgSundayGrounds as readonly unknown[]).includes(value);
