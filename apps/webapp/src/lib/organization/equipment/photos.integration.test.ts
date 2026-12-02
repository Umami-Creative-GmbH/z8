import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { integrationAdminPool } from "@/test/integration-database";

const session = vi.hoisted(() => ({
	userId: "t2104p-owner" as string | null,
	organizationId: "t2104p-org",
}));
const storage = vi.hoisted(() => ({
	objects: new Map<string, Uint8Array>(),
	failDelete: false,
}));
const clock = vi.hoisted(() => ({ now: "2026-11-04T23:30:00Z" }));
vi.mock("@/lib/datetime/temporal-core", async (original) => {
	const actual = await original<typeof import("@/lib/datetime/temporal-core")>();
	return { ...actual, systemClock: { nowInstant: () => actual.parseInstant(clock.now) } };
});
vi.mock("next/server", async (original) =>
	(await import("@/test/integration-harness")).nextServer(original),
);
vi.mock("next/headers", async () => (await import("@/test/integration-harness")).nextHeaders());
vi.mock("next/cache", async (original) =>
	(await import("@/test/integration-harness")).nextCache(original),
);
vi.mock("@/lib/domain/request-origin", () => ({
	resolvePublicRequestOrigin: async () => "https://z8.example.test",
}));
vi.mock("@/lib/auth", () => ({
	auth: {
		api: {
			getSession: async () =>
				session.userId
					? {
							user: { id: session.userId, role: "user" },
							session: {
								id: `session-${session.userId}`,
								userId: session.userId,
								activeOrganizationId: session.organizationId,
							},
						}
					: null,
		},
	},
}));
const limits = vi.hoisted(() => ({ endpoints: [] as string[] }));
vi.mock("@/lib/rate-limit", async (original) => ({
	...(await original<typeof import("@/lib/rate-limit")>()),
	checkRateLimit: async (_key: string, endpoint: string) => {
		limits.endpoints.push(endpoint);
		return { allowed: true, remaining: 59, limit: 60, reset: 0 };
	},
}));
vi.mock("@/lib/storage/export-s3-client", () => ({
	getStorageConfig: async () => ({ bucket: "private" }),
	uploadPrivateObject: async (_org: string, key: string, data: Uint8Array) => {
		storage.objects.set(key, data);
		return { bucket: "private", versionId: null };
	},
	readPrivateObject: async ({ key }: { key: string }) => {
		const data = storage.objects.get(key);
		if (!data) throw new Error("Missing object");
		return data;
	},
	deletePrivateObjectVersions: async ({ key }: { key: string }) => {
		if (storage.failDelete) throw new Error("Storage unavailable");
		storage.objects.delete(key);
	},
}));

const actions = await import("./actions");
const photoActions = await import("./photo-actions");
const route = await import("@/app/api/organization/equipment/photos/[photoId]/route");
const pool = integrationAdminPool();
const origin = "https://z8.example.test";
const ids = {
	holder: "21040000-0000-4000-8000-000000000001",
	other: "21040000-0000-4000-8000-000000000002",
	officer: "21040000-0000-4000-8000-000000000003",
	manager: "21040000-0000-4000-8000-000000000004",
	foreign: "21040000-0000-4000-8000-000000000005",
};

async function clean() {
	await pool.query("delete from organization where id like 't2104p-%'");
	await pool.query("delete from equipment_photo_upload where organization_id like 't2104p-%'");
	await pool.query('delete from "user" where id like $1', ["t2104p-%"]);
}
beforeAll(async () => {
	await clean();
	for (const org of ["t2104p-org", "t2104p-other"])
		await pool.query(
			"insert into organization(id,name,slug,timezone,equipment_enabled,created_at) values($1,$1,$1,'Europe/Berlin',true,now())",
			[org],
		);
	for (const [name, org, role, employeeId, employeeRole] of [
		["owner", "t2104p-org", "owner", null, null],
		["admin", "t2104p-org", "admin", null, null],
		["holder", "t2104p-org", "member", ids.holder, "employee"],
		["other", "t2104p-org", "member", ids.other, "employee"],
		["officer", "t2104p-org", "member", ids.officer, "employee"],
		["manager", "t2104p-org", "member", ids.manager, "manager"],
		["foreign", "t2104p-other", "owner", ids.foreign, "admin"],
	] as const) {
		await pool.query(
			'insert into "user"(id,name,email,created_at,updated_at) values($1,$1,$2,now(),now())',
			[`t2104p-${name}`, `${name}@t2104p.example.test`],
		);
		await pool.query(
			"insert into member(id,user_id,organization_id,role,status,created_at) values($1,$1,$2,$3,'approved',now())",
			[`t2104p-${name}`, org, role],
		);
		if (employeeId)
			await pool.query(
				"insert into employee(id,user_id,organization_id,role,is_active,updated_at) values($1,$2,$3,$4,true,now())",
				[employeeId, `t2104p-${name}`, org, employeeRole],
			);
	}
});
afterAll(clean);
beforeEach(async () => {
	session.userId = "t2104p-owner";
	session.organizationId = "t2104p-org";
	clock.now = "2026-11-04T23:30:00Z";
	storage.objects.clear();
	storage.failDelete = false;
	limits.endpoints = [];
	await pool.query("delete from equipment_photo where organization_id like 't2104p-%'");
	await pool.query("delete from equipment_photo_upload where organization_id like 't2104p-%'");
	for (const table of [
		"equipment_officer_grant",
		"equipment_assignment",
		"equipment_command",
		"equipment_setup_command",
		"equipment_item",
		"equipment_type",
		"equipment_policy",
	])
		await pool.query(`delete from ${table} where organization_id like 't2104p-%'`);
	await pool.query("delete from audit_log where organization_id like 't2104p-%'");
	await pool.query("update organization set equipment_enabled=true where id like 't2104p-%'");
});

async function ok<T>(result: Promise<{ success: true; data: T } | { success: false }>) {
	const outcome = await result;
	if (!outcome.success) throw new Error(JSON.stringify(outcome));
	const data = outcome.data as T & { ok?: boolean };
	if (data.ok === false) throw new Error(JSON.stringify(data));
	return data;
}
/** A refused photo command: a `ValidationError` carrying its stable refusal code. */
const refusal = (code: string, details?: Record<string, unknown>) => ({
	success: false,
	code: "ValidationError",
	refusal: code,
	...(details ? { details } : {}),
});
const setup = (input: Record<string, unknown>) =>
	ok(actions.changeEquipmentSetup({ requestId: crypto.randomUUID(), ...input })) as Promise<{
		id: string;
		revision: number;
	}>;
const change = (input: Record<string, unknown>) =>
	ok(actions.changeEquipment({ requestId: crypto.randomUUID(), ...input })) as Promise<{
		id: string;
		revision: number;
	}>;

/** A laptop type and one registered laptop nobody holds yet. */
async function registerLaptop(identifier = "L-01") {
	await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 }).catch(
		() => undefined,
	);
	const [existing] = (
		await pool.query(
			"select id from equipment_type where organization_id='t2104p-org' and name='Laptop'",
		)
	).rows;
	const typeId =
		existing?.id ??
		(
			await setup({
				kind: "create_type",
				name: "Laptop",
				trackingMode: "individual",
				defaultReturnRequired: true,
			})
		).id;
	const item = await setup({ kind: "register_item", typeId, identifier });
	return { typeId: typeId as string, itemId: item.id };
}
const issue = (itemId: string, employeeId: string, expectedRevision: number) =>
	change({
		kind: "issue_individual",
		itemId,
		employeeId,
		expectedRevision,
		actualDate: "2026-11-01",
		condition: "good",
		returnRequired: true,
	});

type Subject = { kind: "item"; itemId: string } | { kind: "type"; typeId: string };
const initiate = (subject: Subject, uploadIds = [crypto.randomUUID()]) =>
	photoActions.initiateEquipmentPhotoUpload({ subject, uploadIds });
async function upload(id: string, bytes?: Uint8Array, type = "image/png", from: string = origin) {
	// Behind the reverse proxy Next sees its listening address, not the public origin.
	return route.POST(
		new Request(`http://localhost:3000/api/organization/equipment/photos/${id}`, {
			method: "POST",
			headers: { origin: from, host: "z8.example.test", "content-type": type },
			body: bytes ?? (await image()),
		}),
		{ params: Promise.resolve({ photoId: id }) },
	);
}
/** Reserve and upload one photo, returning its identity. */
async function addPhoto(subject: Subject) {
	const reserved = await ok(initiate(subject));
	const [id] = (reserved as { uploadIds: string[] }).uploadIds;
	const response = await upload(id);
	if (response.status !== 200) throw new Error(await response.text());
	return id;
}
const read = (id: string) =>
	route.GET(new Request(`${origin}/api/organization/equipment/photos/${id}`), {
		params: Promise.resolve({ photoId: id }),
	});
async function image() {
	return sharp({ create: { width: 80, height: 40, channels: 3, background: "blue" } })
		.png()
		.toBuffer();
}
async function itemPage(itemId: string) {
	const result = await actions.getEquipmentItem(itemId);
	if (!result.success || result.data.kind !== "item") throw new Error(JSON.stringify(result));
	return result.data;
}
const officerGrant = (
	scope: "all" | "selected",
	employeeIds: string[] = [],
	expectedRevision = 0,
) =>
	ok(
		actions.changeEquipmentOfficerGrant({
			kind: "set_officer_grant",
			requestId: crypto.randomUUID(),
			employeeId: ids.officer,
			expectedRevision,
			scope,
			teamIds: [],
			employeeIds,
		}),
	);
const audits = async (action: string) =>
	(
		await pool.query(
			"select performed_by, changes from audit_log where organization_id='t2104p-org' and action=$1 order by timestamp",
			[action],
		)
	).rows;

describe("item photos", () => {
	it("lets an owner add an item photo that becomes its cover and is served privately as WebP", async () => {
		const { itemId } = await registerLaptop();
		const id = await addPhoto({ kind: "item", itemId });
		const page = await itemPage(itemId);
		expect(page.view.itemPhotos).toMatchObject({
			canManage: true,
			photos: [{ id, cover: true, width: 80, height: 40 }],
		});
		expect(page.item.photo).toMatchObject({ id, url: `/api/organization/equipment/photos/${id}` });
		const delivered = await read(id);
		expect(delivered.status).toBe(200);
		expect(delivered.headers.get("cache-control")).toBe("private, no-store");
		expect((await sharp(Buffer.from(await delivered.arrayBuffer())).metadata()).format).toBe(
			"webp",
		);
		expect(await audits("equipment.photo_added")).toEqual([
			{ performed_by: "t2104p-owner", changes: expect.stringContaining(id) },
		]);
	});

	it("refuses a binary sent from another site, and from the listening address, before reading it", async () => {
		const { itemId } = await registerLaptop();
		const [id] = ((await ok(initiate({ kind: "item", itemId }))) as { uploadIds: string[] })
			.uploadIds;
		expect((await upload(id, undefined, "image/png", "https://attacker.test")).status).toBe(403);
		expect((await upload(id, undefined, "image/png", "http://localhost:3000")).status).toBe(403);
		expect((await upload(id)).status).toBe(200);
	});

	it("keeps an item to ten photos, lets staff choose the cover and promotes the oldest when the cover goes", async () => {
		const { itemId } = await registerLaptop();
		const subject = { kind: "item" as const, itemId };
		const first = await addPhoto(subject);
		const rest = await ok(
			initiate(
				subject,
				Array.from({ length: 9 }, () => crypto.randomUUID()),
			),
		);
		for (const id of (rest as { uploadIds: string[] }).uploadIds)
			expect((await upload(id)).status).toBe(200);
		expect(await initiate(subject)).toMatchObject(refusal("photo_limit", { remaining: 0 }));
		const page = await itemPage(itemId);
		expect(page.view.itemPhotos?.photos).toHaveLength(10);
		const [, second, third] = page.view.itemPhotos?.photos.map((p) => p.id) ?? [];
		expect(await photoActions.setEquipmentPhotoCover({ photoId: third })).toEqual({
			success: true,
			data: { photoId: third },
		});
		expect((await itemPage(itemId)).item.photo?.id).toBe(third);
		expect(await photoActions.deleteEquipmentPhoto({ photoId: third })).toMatchObject({
			success: true,
			data: { removed: true },
		});
		const after = await itemPage(itemId);
		expect(after.view.itemPhotos?.photos.find((p) => p.cover)?.id).toBe(first);
		expect(after.view.itemPhotos?.photos).toHaveLength(9);
		expect(second).toBeTruthy();
		expect(await audits("equipment.photo_cover_chosen")).toEqual([
			{ performed_by: "t2104p-owner", changes: expect.stringContaining(third) },
		]);
	});

	it("deletes the stored object on removal and records who removed which photo", async () => {
		const { itemId } = await registerLaptop();
		const id = await addPhoto({ kind: "item", itemId });
		expect(storage.objects.size).toBe(1);
		session.userId = "t2104p-admin";
		expect(await photoActions.deleteEquipmentPhoto({ photoId: id })).toMatchObject({
			success: true,
			data: { removed: true },
		});
		expect(storage.objects.size).toBe(0);
		expect((await read(id)).status).toBe(404);
		expect(await audits("equipment.photo_removed")).toEqual([
			{ performed_by: "t2104p-admin", changes: expect.stringContaining(id) },
		]);
		// Removing again is a no-op, not a second audit entry.
		expect(await photoActions.deleteEquipmentPhoto({ photoId: id })).toMatchObject({
			success: true,
			data: { removed: false },
		});
		expect(await audits("equipment.photo_removed")).toHaveLength(1);
	});

	it("leaves a failed object deletion queued for the cleanup job", async () => {
		const { itemId } = await registerLaptop();
		const id = await addPhoto({ kind: "item", itemId });
		storage.failDelete = true;
		expect(await photoActions.deleteEquipmentPhoto({ photoId: id })).toMatchObject({
			success: true,
			data: { removed: true },
		});
		expect(storage.objects.size).toBe(1);
		storage.failDelete = false;
		// The removal queued the object at the database's now().
		clock.now = "2030-01-01T00:00:00Z";
		const { runEquipmentPhotoCleanupJob } = await import("@/lib/jobs/equipment-photo-cleanup");
		expect(await runEquipmentPhotoCleanupJob()).toMatchObject({ deleted: 1 });
		expect(storage.objects.size).toBe(0);
	});

	it("lets only staff who may manage the item's availability add, cover or remove its photos", async () => {
		const { itemId } = await registerLaptop();
		const held = await issue(itemId, ids.holder, 1);
		const existing = await addPhoto({ kind: "item", itemId });
		const pending = ((await ok(initiate({ kind: "item", itemId }))) as { uploadIds: string[] })
			.uploadIds[0];
		const grant = (scope: "all" | "selected", employeeIds: string[], expectedRevision = 0) =>
			ok(
				actions.changeEquipmentOfficerGrant({
					kind: "set_officer_grant",
					requestId: crypto.randomUUID(),
					employeeId: ids.officer,
					expectedRevision,
					scope,
					teamIds: [],
					employeeIds,
				}),
			);
		await grant("selected", [ids.other]);
		const refused = { success: false, code: "AuthorizationError" };
		for (const user of ["t2104p-officer", "t2104p-manager", "t2104p-holder", "t2104p-other"]) {
			session.userId = user;
			expect(await initiate({ kind: "item", itemId })).toMatchObject(refused);
			expect(await photoActions.setEquipmentPhotoCover({ photoId: existing })).toMatchObject(
				refused,
			);
			expect(await photoActions.deleteEquipmentPhoto({ photoId: existing })).toMatchObject(refused);
		}
		// The owner's pending upload cannot be finished by anybody else.
		session.userId = "t2104p-officer";
		expect((await upload(pending)).status).toBe(404);
		// An officer covering the holder may.
		session.userId = "t2104p-owner";
		await grant("selected", [ids.holder], 1);
		session.userId = "t2104p-officer";
		const officerPhoto = await addPhoto({ kind: "item", itemId });
		expect(await photoActions.deleteEquipmentPhoto({ photoId: officerPhoto })).toMatchObject({
			success: true,
			data: { removed: true },
		});
		expect(held.id).toBeTruthy();
	});

	it("lets a whole-organization officer manage photos of an item without a covered assignment", async () => {
		const { itemId } = await registerLaptop();
		await ok(
			actions.changeEquipmentOfficerGrant({
				kind: "set_officer_grant",
				requestId: crypto.randomUUID(),
				employeeId: ids.officer,
				expectedRevision: 0,
				scope: "all",
				teamIds: [],
				employeeIds: [],
			}),
		);
		session.userId = "t2104p-officer";
		const id = await addPhoto({ kind: "item", itemId });
		expect((await read(id)).status).toBe(200);
	});

	it("refuses to replay an attached upload once equipment is off or the uploader's grant is revoked", async () => {
		const { itemId } = await registerLaptop();
		await issue(itemId, ids.holder, 1);
		await officerGrant("selected", [ids.holder]);
		session.userId = "t2104p-officer";
		const id = await addPhoto({ kind: "item", itemId });
		const pending = ((await ok(initiate({ kind: "item", itemId }))) as { uploadIds: string[] })
			.uploadIds[0];
		const refusedWithoutPhoto = async (response: Response) => {
			expect(response.status).toBe(403);
			expect(await response.json()).not.toHaveProperty("photo");
		};
		await pool.query("update organization set equipment_enabled=false where id='t2104p-org'");
		await refusedWithoutPhoto(await upload(id));
		await pool.query("update organization set equipment_enabled=true where id='t2104p-org'");
		session.userId = "t2104p-owner";
		await ok(
			actions.changeEquipmentOfficerGrant({
				kind: "revoke_officer_grant",
				requestId: crypto.randomUUID(),
				employeeId: ids.officer,
				expectedRevision: 1,
			}),
		);
		session.userId = "t2104p-officer";
		const counted = limits.endpoints.length;
		await refusedWithoutPhoto(await upload(id));
		// A pending upload is refused before its body is read or counted.
		await refusedWithoutPhoto(await upload(pending));
		expect(limits.endpoints.length).toBe(counted);
		expect(storage.objects.size).toBe(1);
	});

	it("counts equipment uploads against their own decoding budget, not the vehicle one", async () => {
		const { itemId } = await registerLaptop();
		await addPhoto({ kind: "item", itemId });
		expect(limits.endpoints).toEqual(["equipmentPhotoUpload"]);
	});

	it("answers a missing photo like one outside the caller's scope, unless they see the whole organization", async () => {
		const { itemId } = await registerLaptop();
		await issue(itemId, ids.holder, 1);
		const existing = await addPhoto({ kind: "item", itemId });
		const missing = crypto.randomUUID();
		const refused = { success: false, code: "AuthorizationError" };
		const commands = (photoId: string) => [
			photoActions.deleteEquipmentPhoto({ photoId }),
			photoActions.setEquipmentPhotoCover({ photoId }),
			photoActions.reconcileEquipmentPhoto({ uploadId: photoId }),
		];
		await officerGrant("selected", [ids.other]);
		for (const user of ["t2104p-officer", "t2104p-holder", "t2104p-manager"]) {
			session.userId = user;
			for (const photoId of [existing, missing])
				for (const outcome of await Promise.all(commands(photoId)))
					expect(outcome).toMatchObject(refused);
		}
		session.userId = "t2104p-owner";
		await officerGrant("all", [], 1);
		for (const user of ["t2104p-owner", "t2104p-admin", "t2104p-officer"]) {
			session.userId = user;
			const [removed, covered, reconciled] = await Promise.all(commands(missing));
			expect(removed).toMatchObject(refusal("not_found"));
			expect(covered).toMatchObject(refusal("not_found"));
			expect(reconciled).toMatchObject(refusal("upload_not_found"));
		}
	});

	it("serves a scoped officer only the cover of an item they covered before it moved out of scope", async () => {
		const { itemId } = await registerLaptop();
		const held = await issue(itemId, ids.holder, 1);
		const cover = await addPhoto({ kind: "item", itemId });
		const gallery = await addPhoto({ kind: "item", itemId });
		await change({
			kind: "receive_individual",
			assignmentId: held.id,
			expectedRevision: 1,
			actualDate: "2026-11-02",
			condition: "good",
		});
		const [{ revision }] = (
			await pool.query("select revision from equipment_item where id=$1", [itemId])
		).rows;
		await change({
			kind: "issue_individual",
			itemId,
			employeeId: ids.other,
			expectedRevision: revision,
			actualDate: "2026-11-03",
			condition: "good",
			returnRequired: true,
		});
		await officerGrant("selected", [ids.holder]);
		session.userId = "t2104p-officer";
		// The item itself is now outside the officer's scope.
		expect(await photoActions.setEquipmentPhotoCover({ photoId: gallery })).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect((await read(cover)).status).toBe(200);
		expect((await read(gallery)).status).toBe(404);
	});

	it("refuses photos of an archived item but keeps retired and archived items' photos visible", async () => {
		const { itemId } = await registerLaptop();
		const id = await addPhoto({ kind: "item", itemId });
		const retired = await change({ kind: "retire_item", itemId, expectedRevision: 1 });
		const second = await addPhoto({ kind: "item", itemId });
		await setup({ kind: "archive_item", id: itemId, expectedRevision: retired.revision });
		expect(await initiate({ kind: "item", itemId })).toMatchObject(refusal("archived"));
		expect(await photoActions.deleteEquipmentPhoto({ photoId: second })).toMatchObject(
			refusal("archived"),
		);
		expect((await read(id)).status).toBe(200);
		expect((await itemPage(itemId)).view.itemPhotos).toMatchObject({
			canManage: false,
			photos: [{ id }, { id: second }],
		});
	});

	it("refuses another organization's and every request while equipment is off, keeping photos stored", async () => {
		const { itemId } = await registerLaptop();
		const id = await addPhoto({ kind: "item", itemId });
		const pending = ((await ok(initiate({ kind: "item", itemId }))) as { uploadIds: string[] })
			.uploadIds[0];
		session.userId = "t2104p-foreign";
		session.organizationId = "t2104p-other";
		expect((await read(id)).status).toBe(404);
		expect(await initiate({ kind: "item", itemId })).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect(await photoActions.deleteEquipmentPhoto({ photoId: id })).toMatchObject(
			refusal("not_found"),
		);
		session.userId = "t2104p-owner";
		session.organizationId = "t2104p-org";
		await pool.query("update organization set equipment_enabled=false where id='t2104p-org'");
		expect((await read(id)).status).toBe(403);
		expect((await upload(pending)).status).toBe(403);
		expect(await initiate({ kind: "item", itemId })).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect(await photoActions.deleteEquipmentPhoto({ photoId: id })).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		expect(storage.objects.size).toBe(1);
		await pool.query("update organization set equipment_enabled=true where id='t2104p-org'");
		expect((await read(id)).status).toBe(200);
	});

	it.each([
		["truncated PNG", Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), "image/png"],
		["HEIC", Buffer.from("not decoded"), "image/heic"],
		["SVG", Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), "image/svg+xml"],
	])("refuses a %s upload without attaching anything", async (_name, bytes, mime) => {
		const { itemId } = await registerLaptop();
		const id = ((await ok(initiate({ kind: "item", itemId }))) as { uploadIds: string[] })
			.uploadIds[0];
		expect((await upload(id, bytes, mime)).status).toBe(400);
		expect((await itemPage(itemId)).view.itemPhotos?.photos).toEqual([]);
		expect(storage.objects.size).toBe(0);
	});
});

describe("type photos and what each view shows", () => {
	it("lets owners and admins add, replace and remove the one type photo, and nobody else", async () => {
		const { typeId } = await registerLaptop();
		const subject = { kind: "type" as const, typeId };
		const first = await addPhoto(subject);
		session.userId = "t2104p-admin";
		const replacement = await addPhoto(subject);
		expect((await read(first)).status).toBe(404);
		expect(storage.objects.size).toBe(1);
		expect(await initiate(subject, [crypto.randomUUID(), crypto.randomUUID()])).toMatchObject(
			refusal("photo_limit", { remaining: 1 }),
		);
		const settings = await actions.getEquipmentSetup();
		if (!settings.success) throw new Error(JSON.stringify(settings));
		expect(settings.data.types.find((type) => type.id === typeId)?.photo?.id).toBe(replacement);
		await ok(
			actions.changeEquipmentOfficerGrant({
				kind: "set_officer_grant",
				requestId: crypto.randomUUID(),
				employeeId: ids.officer,
				expectedRevision: 0,
				scope: "all",
				teamIds: [],
				employeeIds: [],
			}),
		);
		session.userId = "t2104p-officer";
		expect(await initiate(subject)).toMatchObject({ success: false, code: "AuthorizationError" });
		expect(await photoActions.deleteEquipmentPhoto({ photoId: replacement })).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		// Officers still see the type photo.
		expect((await read(replacement)).status).toBe(200);
		session.userId = "t2104p-owner";
		expect(await photoActions.deleteEquipmentPhoto({ photoId: replacement })).toMatchObject({
			success: true,
			data: { removed: true },
		});
		expect(storage.objects.size).toBe(0);
		expect((await audits("equipment.photo_removed")).map((a) => a.changes)).toEqual([
			expect.stringContaining(first),
			expect.stringContaining(replacement),
		]);
	});

	it("shows the item's cover, otherwise its type's photo, otherwise none, in staff and personal views", async () => {
		const { typeId, itemId } = await registerLaptop();
		const bare = (await registerLaptop("L-02")).itemId;
		const typePhoto = await addPhoto({ kind: "type", typeId });
		const cover = await addPhoto({ kind: "item", itemId });
		await issue(itemId, ids.holder, 1);
		const overview = await actions.getEquipmentOverview();
		if (!overview.success) throw new Error(JSON.stringify(overview));
		const photoOf = (id: string) =>
			overview.data.readinessItems.find((item) => item.id === id)?.photo?.id;
		expect(photoOf(itemId)).toBe(cover);
		expect(photoOf(bare)).toBe(typePhoto);
		expect(overview.data.assignments[0].photo?.id).toBe(cover);
		expect(overview.data.availableItems.find((item) => item.id === bare)?.photo?.id).toBe(
			typePhoto,
		);
		expect(overview.data.registrationTypes.find((type) => type.id === typeId)?.photo?.id).toBe(
			typePhoto,
		);
		await photoActions.deleteEquipmentPhoto({ photoId: typePhoto });
		const settings = await actions.getEquipmentSetup();
		if (!settings.success) throw new Error(JSON.stringify(settings));
		expect(settings.data.items.find((item) => item.id === bare)?.photo ?? null).toBeNull();
		expect(settings.data.items.find((item) => item.id === itemId)?.photo?.id).toBe(cover);
		session.userId = "t2104p-holder";
		const mine = await actions.getMyEquipment();
		if (!mine.success) throw new Error(JSON.stringify(mine));
		expect(mine.data.assignments[0].photo?.id).toBe(cover);
	});

	it("shows a scoped officer only thumbnails the image route serves them, falling back to the type photo", async () => {
		const { typeId, itemId: held } = await registerLaptop();
		const available = (await registerLaptop("L-02")).itemId;
		const typePhoto = await addPhoto({ kind: "type", typeId });
		const heldCover = await addPhoto({ kind: "item", itemId: held });
		const unreadableCover = await addPhoto({ kind: "item", itemId: available });
		await issue(held, ids.holder, 1);
		await officerGrant("selected", [ids.holder]);
		session.userId = "t2104p-officer";
		const overview = await actions.getEquipmentOverview();
		if (!overview.success) throw new Error(JSON.stringify(overview));
		expect(overview.data.availableItems.find((item) => item.id === available)?.photo?.id).toBe(
			typePhoto,
		);
		expect(overview.data.assignments[0].photo?.id).toBe(heldCover);
		expect(JSON.stringify(overview.data)).not.toContain(unreadableCover);
		expect((await read(unreadableCover)).status).toBe(404);
		const thumbnails = [
			...overview.data.assignments,
			...overview.data.readinessItems,
			...overview.data.availableItems,
			...overview.data.availableQuantityTypes,
			...overview.data.registrationTypes,
		].flatMap((entry) => (entry.photo ? [entry.photo.id] : []));
		expect(thumbnails.length).toBeGreaterThan(0);
		for (const id of new Set(thumbnails)) expect((await read(id)).status).toBe(200);
	});

	it("shows the departure preview's outstanding returns with the photo the image route serves its reader", async () => {
		const { typeId, itemId } = await registerLaptop();
		const bare = (await registerLaptop("L-02")).itemId;
		const typePhoto = await addPhoto({ kind: "type", typeId });
		const cover = await addPhoto({ kind: "item", itemId });
		await issue(itemId, ids.holder, 1);
		await issue(bare, ids.holder, 1);
		const { previewEmployeeDeparture } = await import("@/lib/employee-lifecycle/queries");
		const { parseInstant } = await import("@/lib/datetime/temporal-core");
		const { db } = await import("@/db");
		const returns = async () => {
			const result = await previewEmployeeDeparture(db, {
				organizationId: "t2104p-org",
				employeeId: ids.holder,
				actorUserId: "t2104p-owner",
				lastWorkingDay: null,
				replacementEmployeeId: null,
				now: parseInstant(clock.now),
			});
			if (result.kind !== "ok") throw new Error(JSON.stringify(result));
			return result.preview.equipment.map((entry) => [entry.identifier, entry.photo?.id ?? null]);
		};
		expect(await returns()).toEqual([
			["L-01", cover],
			["L-02", typePhoto],
		]);
		for (const id of [cover, typePhoto]) expect((await read(id)).status).toBe(200);
		// Switched off, the returns stay listed; the route serves no photo, so none shows.
		await pool.query("update organization set equipment_enabled=false where id='t2104p-org'");
		expect(await returns()).toEqual([
			["L-01", null],
			["L-02", null],
		]);
		expect((await read(cover)).status).toBe(403);
	});

	it("lets employees see only the photo on their own retained assignments, and managers nothing", async () => {
		const { typeId, itemId } = await registerLaptop();
		const otherItem = (await registerLaptop("L-02")).itemId;
		const typePhoto = await addPhoto({ kind: "type", typeId });
		const cover = await addPhoto({ kind: "item", itemId });
		const second = await addPhoto({ kind: "item", itemId });
		const foreignCover = await addPhoto({ kind: "item", itemId: otherItem });
		await issue(itemId, ids.holder, 1);
		session.userId = "t2104p-holder";
		expect((await read(cover)).status).toBe(200);
		expect((await read(typePhoto)).status).toBe(200);
		expect((await read(second)).status).toBe(404);
		expect((await read(foreignCover)).status).toBe(404);
		expect(await initiate({ kind: "item", itemId })).toMatchObject({
			success: false,
			code: "AuthorizationError",
		});
		for (const user of ["t2104p-other", "t2104p-manager"]) {
			session.userId = user;
			for (const id of [cover, typePhoto, second]) expect((await read(id)).status).toBe(404);
		}
	});

	it("is not personal history: exports leave photos out and retention cleanup keeps them", async () => {
		const { typeId, itemId } = await registerLaptop();
		const typePhoto = await addPhoto({ kind: "type", typeId });
		const cover = await addPhoto({ kind: "item", itemId });
		const held = await issue(itemId, ids.holder, 1);
		await change({
			kind: "receive_individual",
			assignmentId: held.id,
			expectedRevision: 1,
			actualDate: "2026-11-02",
			condition: "good",
		});
		const { equipmentCollector } = await import("@/lib/personal-data-export/collectors/equipment");
		const { db } = await import("@/db");
		const exported = JSON.stringify(
			await equipmentCollector.collect(db, {
				organizationId: "t2104p-org",
				employeeId: ids.holder,
				userId: "t2104p-holder",
				kind: "employee",
			}),
		);
		expect(exported).toContain("L-01");
		for (const leak of [
			cover,
			typePhoto,
			"equipment-photos/",
			"/api/organization/equipment/photos",
		])
			expect(exported).not.toContain(leak);
		clock.now = "2029-01-01T00:00:00Z";
		const { runEquipmentRetentionJob } = await import("@/lib/jobs/equipment-retention");
		expect(await runEquipmentRetentionJob()).toMatchObject({ errors: [] });
		const page = await itemPage(itemId);
		expect(page.view.assignments).toEqual([]);
		expect(page.item.personalHistoryCleaned).toBe(true);
		expect(page.view.itemPhotos?.photos.map((p) => p.id)).toEqual([cover]);
		expect((await read(cover)).status).toBe(200);
		expect((await read(typePhoto)).status).toBe(200);
		expect(storage.objects.size).toBe(2);
	});

	it("lets staff add item photos right after registering and issuing an item", async () => {
		await setup({ kind: "configure_policy", retentionMonths: 24, expectedRevision: 0 });
		const type = await setup({
			kind: "create_type",
			name: "Phone",
			trackingMode: "individual",
			defaultReturnRequired: true,
		});
		await ok(
			actions.changeEquipmentOfficerGrant({
				kind: "set_officer_grant",
				requestId: crypto.randomUUID(),
				employeeId: ids.officer,
				expectedRevision: 0,
				scope: "selected",
				teamIds: [],
				employeeIds: [ids.holder],
			}),
		);
		session.userId = "t2104p-officer";
		const registered = await change({
			kind: "register_and_issue_individual",
			expectedRevision: 0,
			typeId: type.id,
			identifier: "P-01",
			employeeId: ids.holder,
			actualDate: "2026-11-01",
			condition: "good",
			returnRequired: true,
		});
		const [assignment] = (
			await pool.query("select item_id from equipment_assignment where id=$1", [registered.id])
		).rows;
		const id = await addPhoto({ kind: "item", itemId: assignment.item_id });
		expect((await itemPage(assignment.item_id)).item.photo?.id).toBe(id);
	});
});
