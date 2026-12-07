import type { useTranslate } from "@tolgee/react";
import type { Section14Permission } from "@/lib/statutory/youth/section-14-permissions";

type Translate = ReturnType<typeof useTranslate>["t"];

/** A permission of § 14 JArbSchG as admins read it: sector, hours, age and paragraph (#2221). */
export function section14PermissionLabel(permission: Section14Permission, t: Translate): string {
	switch (permission) {
		case "abs_2_nr_1":
			return t(
				"settings.contracts.reviews.youth.section14Permission.abs_2_nr_1",
				"Hospitality and fairgrounds: until 22:00, from 16 (Abs. 2 Nr. 1)",
			);
		case "abs_2_nr_2":
			return t(
				"settings.contracts.reviews.youth.section14Permission.abs_2_nr_2",
				"Multi-shift operations: until 23:00, from 16 (Abs. 2 Nr. 2)",
			);
		case "abs_2_nr_3":
			return t(
				"settings.contracts.reviews.youth.section14Permission.abs_2_nr_3",
				"Agriculture: from 05:00 or until 21:00, from 16 (Abs. 2 Nr. 3)",
			);
		case "abs_2_nr_4":
			return t(
				"settings.contracts.reviews.youth.section14Permission.abs_2_nr_4",
				"Bakeries and pastry shops: from 05:00, from 16 (Abs. 2 Nr. 4)",
			);
		case "abs_3":
			return t(
				"settings.contracts.reviews.youth.section14Permission.abs_3",
				"Bakeries: from 04:00, from 17 (Abs. 3)",
			);
		case "abs_5_s_1":
			return t(
				"settings.contracts.reviews.youth.section14Permission.abs_5_s_1",
				"Usual working time ends after 20:00 for transport reasons: until 21:00, from 15, after notifying the supervisory authority, where it spares the minor unnecessary waiting (Abs. 5 S. 1)",
			);
		case "abs_5_s_2":
			return t(
				"settings.contracts.reviews.youth.section14Permission.abs_5_s_2",
				"Multi-shift operations: from 05:30 or until 23:30, from 16, after notifying the supervisory authority, where it spares the minor unnecessary waiting (Abs. 5 S. 2)",
			);
		case "abs_6":
			return t(
				"settings.contracts.reviews.youth.section14Permission.abs_6",
				"Workplace with extraordinary heat, in the warm season: from 05:00, from 15 (Abs. 6)",
			);
	}
}
