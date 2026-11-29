import { type SelectableEmployee, toSelectableEmployee } from "@/components/employee-select";
import type { EquipmentPickerPerson } from "@/lib/organization/equipment/contracts";

/**
 * An employee as a row of an equipment picker (Q42): their own avatar, and the
 * position, team and role the selector shows and searches. The caller still
 * filters who is offered by what the server decided.
 */
export function toEquipmentPickerEmployee(
	person: EquipmentPickerPerson,
	{ former }: { former: boolean },
): SelectableEmployee {
	return toSelectableEmployee({
		id: person.id,
		userId: person.userId,
		name: person.name,
		image: person.image,
		position: person.position,
		role: person.role,
		team: person.team,
		isActive: !former,
		isFormer: former,
	});
}
