import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auditLog } from "@/db";
import { deleteOldAuditLogs } from "./cleanup";

const {
	deleteMock,
	updateMock,
	setMock,
	updateWhereMock,
	whereMock,
	returningMock,
	infoMock,
	errorMock,
	sqlMock,
} = vi.hoisted(() => ({
	deleteMock: vi.fn(),
	updateMock: vi.fn(),
	setMock: vi.fn(),
	updateWhereMock: vi.fn(),
	whereMock: vi.fn(),
	returningMock: vi.fn(),
	infoMock: vi.fn(),
	errorMock: vi.fn(),
	sqlMock: vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values })),
}));

vi.mock("drizzle-orm", () => ({
	sql: sqlMock,
	and: (...conditions: unknown[]) => ({ and: conditions }),
	eq: (column: unknown, value: unknown) => ({ eq: [column, value] }),
	lt: (column: unknown, value: unknown) => ({ lt: [column, value] }),
	isNotNull: (column: unknown) => ({ isNotNull: column }),
}));

vi.mock("@/db", () => ({
	auditLog: {
		id: "auditLog.id",
		timestamp: "auditLog.timestamp",
		entityType: "auditLog.entityType",
		action: "auditLog.action",
		employeeId: "auditLog.employeeId",
		changes: "auditLog.changes",
	},
	db: {
		delete: deleteMock,
		update: updateMock,
	},
}));

vi.mock("@/lib/logger", () => ({
	createLogger: () => ({
		info: infoMock,
		error: errorMock,
	}),
}));

describe("deleteOldAuditLogs", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-05-24T12:00:00.000Z"));

		deleteMock.mockReset();
		updateMock.mockReset();
		setMock.mockReset();
		updateWhereMock.mockReset();
		whereMock.mockReset();
		returningMock.mockReset();
		infoMock.mockReset();
		errorMock.mockReset();
		sqlMock.mockClear();

		updateMock.mockReturnValue({ set: setMock });
		setMock.mockReturnValue({ where: updateWhereMock });
		deleteMock.mockReturnValue({ where: whereMock });
		whereMock.mockReturnValue({ returning: returningMock });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("deletes audit logs older than the retention cutoff while preserving durable work_policy.retired boundaries and on-call frame changes of existing employees", async () => {
		returningMock.mockResolvedValue([{ id: "audit-1" }, { id: "audit-2" }]);

		const result = await deleteOldAuditLogs(365);

		expect(result).toBe(2);
		expect(deleteMock).toHaveBeenCalledWith(auditLog);
		expect(sql).toHaveBeenCalledWith(
			expect.arrayContaining([
				"",
				" < ",
				" AND NOT (",
				" = 'work_policy' AND ",
				" = 'work_policy.retired') AND NOT (",
				" = ",
				" AND ",
				" IS NOT NULL)",
			]),
			auditLog.timestamp,
			new Date("2025-05-24T12:00:00.000Z"),
			auditLog.entityType,
			auditLog.action,
			auditLog.action,
			"employee_on_call_frame.changed",
			auditLog.employeeId,
		);
		expect(whereMock).toHaveBeenCalledWith({
			strings: expect.arrayContaining([
				"",
				" < ",
				" AND NOT (",
				" = 'work_policy' AND ",
				" = 'work_policy.retired') AND NOT (",
				" = ",
				" AND ",
				" IS NOT NULL)",
			]),
			values: [
				auditLog.timestamp,
				new Date("2025-05-24T12:00:00.000Z"),
				auditLog.entityType,
				auditLog.action,
				auditLog.action,
				"employee_on_call_frame.changed",
				auditLog.employeeId,
			],
		});
		expect(returningMock).toHaveBeenCalledWith({ id: auditLog.id });
		expect(infoMock).toHaveBeenCalledWith(
			{ deletedCount: 2, olderThanDays: 365 },
			"Old audit logs cleaned up",
		);
	});

	it("drops the changed frames of on-call frame changes older than the cutoff", async () => {
		returningMock.mockResolvedValue([]);

		await deleteOldAuditLogs(365);

		expect(updateMock).toHaveBeenCalledWith(auditLog);
		expect(setMock).toHaveBeenCalledWith({ changes: null });
		expect(updateWhereMock).toHaveBeenCalledWith({
			and: [
				{ lt: [auditLog.timestamp, new Date("2025-05-24T12:00:00.000Z")] },
				{ eq: [auditLog.action, "employee_on_call_frame.changed"] },
				{ isNotNull: auditLog.changes },
			],
		});
	});

	it("uses 365 days as the default retention period", async () => {
		returningMock.mockResolvedValue([{ id: "audit-1" }]);

		const result = await deleteOldAuditLogs();

		expect(result).toBe(1);
		expect(sql).toHaveBeenCalledWith(
			expect.any(Array),
			auditLog.timestamp,
			new Date("2025-05-24T12:00:00.000Z"),
			auditLog.entityType,
			auditLog.action,
			auditLog.action,
			"employee_on_call_frame.changed",
			auditLog.employeeId,
		);
	});

	it("logs cleanup failures and returns zero", async () => {
		const error = new Error("delete failed");
		returningMock.mockRejectedValue(error);

		const result = await deleteOldAuditLogs(30);

		expect(result).toBe(0);
		expect(errorMock).toHaveBeenCalledWith(
			{ error, olderThanDays: 30 },
			"Failed to delete old audit logs",
		);
	});
});
