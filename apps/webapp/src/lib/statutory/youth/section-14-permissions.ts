/**
 * The permissions of § 14 JArbSchG under which an employer may let a minor work at night without
 * the supervisory authority's approval (#2221; "Night-work sector hours" in CONTEXT.md): Abs. 2
 * Nr. 1–4 and Abs. 3 by sector and age, Abs. 5 after notice to the authority, Abs. 6 in heat.
 * Abs. 7 needs the authority's approval and is out of scope. An org admin documenting a night-work
 * sector exception names the one the work rests on; an acknowledgement recorded before #2221 names
 * none and stays valid.
 */
export const section14Permissions = [
	/** Hospitality and fairgrounds until 22:00, from 16. */
	"abs_2_nr_1",
	/** Multi-shift operations until 23:00, from 16. */
	"abs_2_nr_2",
	/** Agriculture from 05:00 or until 21:00, from 16. */
	"abs_2_nr_3",
	/** Bakeries and pastry shops from 05:00, from 16. */
	"abs_2_nr_4",
	/** Bakeries from 04:00, from 17. */
	"abs_3",
	/** Until 21:00 where the usual working time ends after 20:00 for transport reasons, after notice, sparing unnecessary waiting, from 15. */
	"abs_5_s_1",
	/** Multi-shift operations from 05:30 or until 23:30, after notice, sparing unnecessary waiting, from 16. */
	"abs_5_s_2",
	/** From 05:00 in the warm season in workplaces with extraordinary heat, from 15. */
	"abs_6",
] as const;
export type Section14Permission = (typeof section14Permissions)[number];

export const isSection14Permission = (value: unknown): value is Section14Permission =>
	(section14Permissions as readonly unknown[]).includes(value);

/** The permission an acknowledgement's metadata records; null when it records none (before #2221). */
export function recordedSection14Permission(
	metadata: Readonly<Record<string, unknown>>,
): Section14Permission | null {
	const permission = metadata.section14Permission;
	return isSection14Permission(permission) ? permission : null;
}
