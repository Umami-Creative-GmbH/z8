import { Effect } from "effect";
import { getCurrentSettingsAccess } from "@/lib/auth-helpers";
import { organizationAbility } from "@/lib/authorization/organization-ability";
import { runtime } from "@/lib/effect/runtime";
import { loadManagedScope } from "@/lib/organization-action/managed-scope";
import type { EmployeeRole, SettingsAccess } from "@/lib/organization-action/settings-access";

/** The teams whose ICS feeds someone may see and change: every team, or these. */
export type TeamFeedScope = "all" | ReadonlySet<string>;

export function coversTeam(scope: TeamFeedScope, teamId: string | null): boolean {
	return scope === "all" || (teamId !== null && scope.has(teamId));
}

/**
 * Team feeds belong to the people who manage the team: org and workforce admins
 * for every team, scoped managers for the teams whose members or settings they
 * manage, and anyone granted "Manage Calendar" for every team.
 */
export function loadTeamFeedScope(caller: {
	userId: string;
	organizationId: string;
	settingsAccess: SettingsAccess;
	employee: { id: string; role: EmployeeRole } | null;
}) {
	return Effect.gen(function* () {
		const scope = yield* loadManagedScope(caller);
		if (scope.organizationWide) return "all" as TeamFeedScope;
		const ability = yield* organizationAbility(caller);
		return (ability.can("manage", "Calendar") ? "all" : scope.teamIds) as TeamFeedScope;
	});
}

/** The caller's scope in the session's active organization, for the API routes. */
export async function getCurrentTeamFeedScope(): Promise<TeamFeedScope> {
	const caller = await getCurrentSettingsAccess();
	if (!caller?.settingsAccess) return new Set<string>();
	return runtime.runPromise(loadTeamFeedScope(caller));
}
