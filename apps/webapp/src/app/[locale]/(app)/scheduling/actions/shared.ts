import { desc, eq } from "drizzle-orm";
import { Effect } from "effect";
import { db } from "@/db";
import { type employee, location } from "@/db/schema";
import type { AnyAppError } from "@/lib/effect/errors";
import { AuthorizationError, NotFoundError } from "@/lib/effect/errors";
import {
	type AppServices,
	runServerActionSafe,
	type ServerActionResult,
} from "@/lib/effect/result";
import { AuthService } from "@/lib/effect/services/auth.service";
import { DatabaseService } from "@/lib/effect/services/database.service";
import { createLogger } from "@/lib/logger";
import { isPlannerRole } from "@/lib/scheduling/planner-access";
import { findCurrentEmployeeByUserId } from "./current-employee-scope";

export const logger = createLogger("SchedulingActions");
export type CurrentEmployee = typeof employee.$inferSelect;

export interface LocationWithSubareas {
	id: string;
	name: string;
	subareas: Array<{
		id: string;
		name: string;
		isActive: boolean;
	}>;
}

export function runSchedulingAction<A, E extends AnyAppError, R extends AppServices>(
	name: string,
	effect: Effect.Effect<A, E, R>,
) {
	return runServerActionSafe(effect.pipe(Effect.withSpan(name)));
}

export function requireCurrentEmployee(queryName = "getCurrentEmployee") {
	return Effect.gen(function* () {
		const authService = yield* AuthService;
		const dbService = yield* DatabaseService;
		const session = yield* authService.getSession();

		yield* Effect.annotateCurrentSpan("user.id", session.user.id);

		const currentEmployee = yield* dbService.query(queryName, async () => {
			return await findCurrentEmployeeByUserId(
				db,
				session.user.id,
				session.session.activeOrganizationId,
			);
		});

		if (!currentEmployee) {
			return yield* Effect.fail(
				new NotFoundError({
					message: "Employee profile not found",
					entityType: "employee",
					entityId: session.user.id,
				}),
			);
		}

		return { currentEmployee: currentEmployee as CurrentEmployee, session };
	});
}

export function ensureManagerAccess(input: {
	currentEmployee: CurrentEmployee;
	userId: string;
	resource: string;
	action: string;
	message: string;
}) {
	if (isPlannerRole(input.currentEmployee.role)) {
		return Effect.void;
	}

	return Effect.fail(
		new AuthorizationError({
			message: input.message,
			userId: input.userId,
			resource: input.resource,
			action: input.action,
		}),
	);
}

export function requireManagerEmployee(input: {
	action: string;
	message: string;
	queryName?: string;
	resource: string;
}) {
	return Effect.gen(function* () {
		const { currentEmployee, session } = yield* requireCurrentEmployee(input.queryName);

		yield* ensureManagerAccess({
			currentEmployee,
			userId: session.user.id,
			resource: input.resource,
			action: input.action,
			message: input.message,
		});

		return { currentEmployee, session };
	});
}

export function getLocationsWithSubareasForOrganization(organizationId: string) {
	return Effect.gen(function* () {
		const dbService = yield* DatabaseService;

		const locations = yield* dbService.query("getLocationsWithSubareas", async () => {
			return await db.query.location.findMany({
				where: eq(location.organizationId, organizationId),
				with: {
					subareas: {
						columns: {
							id: true,
							name: true,
							isActive: true,
						},
					},
				},
				orderBy: [desc(location.createdAt)],
			});
		});

		return locations.map((currentLocation) => ({
			id: currentLocation.id,
			name: currentLocation.name,
			subareas: currentLocation.subareas,
		}));
	});
}

export type SchedulingActionResult<T> = ServerActionResult<T>;
