import "server-only";
import { and, eq } from "drizzle-orm";
import { user } from "@/db/auth-schema";
import { employee, team } from "@/db/schema";
import type { EquipmentPickerPerson } from "./contracts";

/**
 * The columns an equipment picker shows and searches besides the name (Q42).
 * Select them from `employee` joined to `user` and, with
 * `equipmentPickerTeamJoin`, left-joined to `team`.
 */
export const equipmentPickerColumns = {
	userId: employee.userId,
	image: user.image,
	position: employee.position,
	role: employee.role,
	teamId: team.id,
	teamName: team.name,
};

/** The employee's primary team, only when it belongs to the employee's organization. */
export const equipmentPickerTeamJoin = and(
	eq(team.id, employee.teamId),
	eq(team.organizationId, employee.organizationId),
);

export function equipmentPickerPerson(row: {
	id: string;
	name: string;
	userId: string;
	image: string | null;
	position: string | null;
	role: EquipmentPickerPerson["role"];
	teamId: string | null;
	teamName: string | null;
}): EquipmentPickerPerson {
	return {
		id: row.id,
		userId: row.userId,
		name: row.name,
		image: row.image ?? null,
		position: row.position ?? null,
		role: row.role,
		team: row.teamId && row.teamName ? { id: row.teamId, name: row.teamName } : null,
	};
}
