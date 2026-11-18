"use server";

import { Effect } from "effect";
import { revalidatePath } from "next/cache";
import { AuthorizationError } from "@/lib/effect/errors";
import { runServerActionSafe, type ServerActionResult } from "@/lib/effect/result";
import {
	type PaginatedResult,
	PlatformAdminService,
	type PlatformOrganization,
	type PlatformOrgFilters,
	requirePlatformAdminSession,
} from "@/lib/effect/services/platform-admin.service";

function requireActionSession(expectedSessionId: string) {
	return Effect.tryPromise({
		try: async () => {
			const admin = await requirePlatformAdminSession();
			if (admin.sessionId !== expectedSessionId) throw new Error("Platform session changed");
			return admin;
		},
		catch: () => new AuthorizationError({ message: "Platform admin access required" }),
	});
}

export async function listOrganizationsAction(
	filters: PlatformOrgFilters,
	page: number,
	pageSize: number,
	expectedSessionId: string,
): Promise<ServerActionResult<PaginatedResult<PlatformOrganization>>> {
	const effect = Effect.gen(function* () {
		const adminService = yield* PlatformAdminService;

		yield* requireActionSession(expectedSessionId);

		// List organizations
		return yield* adminService.listOrganizations(filters, { page, pageSize });
	});

	return runServerActionSafe(effect);
}

export async function suspendOrganizationAction(
	organizationId: string,
	reason: string,
	expectedSessionId: string,
): Promise<ServerActionResult<void>> {
	const effect = Effect.gen(function* () {
		const adminService = yield* PlatformAdminService;

		const admin = yield* requireActionSession(expectedSessionId);

		// Suspend organization
		yield* adminService.suspendOrganization(organizationId, reason, admin.userId);

		revalidatePath("/platform-admin/organizations");
	});

	return runServerActionSafe(effect);
}

export async function unsuspendOrganizationAction(
	organizationId: string,
	expectedSessionId: string,
): Promise<ServerActionResult<void>> {
	const effect = Effect.gen(function* () {
		const adminService = yield* PlatformAdminService;

		const admin = yield* requireActionSession(expectedSessionId);

		// Unsuspend organization
		yield* adminService.unsuspendOrganization(organizationId, admin.userId);

		revalidatePath("/platform-admin/organizations");
	});

	return runServerActionSafe(effect);
}

export async function deleteOrganizationAction(
	organizationId: string,
	immediate: boolean,
	skipNotification: boolean,
	expectedSessionId: string,
): Promise<ServerActionResult<void>> {
	const effect = Effect.gen(function* () {
		const adminService = yield* PlatformAdminService;

		const admin = yield* requireActionSession(expectedSessionId);

		// Delete organization
		yield* adminService.deleteOrganization(
			organizationId,
			immediate,
			skipNotification,
			admin.userId,
		);

		revalidatePath("/platform-admin/organizations");
	});

	return runServerActionSafe(effect);
}
