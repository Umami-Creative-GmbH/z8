import { UserAvatar } from "@/components/user-avatar";
import type { BriefingPerson } from "@/lib/manager-daily-briefing/types";

/** The avatar beside an item's title, which already names the person: hidden from screen readers. */
export function TodayPersonAvatar({ person }: { person: BriefingPerson | undefined }) {
	if (!person) return null;
	return (
		<span aria-hidden="true" className="inline-flex shrink-0">
			<UserAvatar image={person.image} seed={person.employeeId} name={person.name} size="sm" />
		</span>
	);
}
