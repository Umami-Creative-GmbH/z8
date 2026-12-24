import { describe, expect, test, vi } from "vitest";
import {
	type ComplianceReport,
	exportComplianceReportAsCsv,
	formatComplianceReportAsHtml,
} from "./audit-report";

vi.mock("@/db", () => ({ db: {} }));

describe("Audit Report Generator", () => {
	test("exportComplianceReportAsCsv should generate valid CSV", async () => {
		const mockReport: ComplianceReport = {
			reportPeriod: { start: "2024-01-01", end: "2024-01-31" },
			summary: { totalEvents: 100, uniqueUsers: 5, uniqueEntities: 20 },
			dailySummaries: [{ date: "2024-01-15", totalEvents: 50, uniqueUsers: 3, byAction: {} }],
			topUsers: [
				{
					userId: "user-1",
					userName: "John Doe",
					userEmail: "john@example.com",
					totalActions: 25,
					actionBreakdown: {},
					firstAction: new Date("2024-01-01"),
					lastAction: new Date("2024-01-31"),
					ipAddresses: ["1.2.3.4"],
				},
			],
			actionBreakdown: [{ action: "employee.created", count: 10, percentage: 10 }],
			entityBreakdown: [{ entityType: "employee", count: 50, percentage: 50 }],
			securityEvents: [],
			warnings: ["Test warning"],
		};

		const csv = exportComplianceReportAsCsv(mockReport);

		expect(csv).toContain("Audit Compliance Report");
		expect(csv).toContain("2024-01-01");
		expect(csv).toContain("2024-01-31");
		expect(csv).toContain("Total Events,100");
		expect(csv).toContain("Test warning");
		expect(csv).toContain("John Doe");
	});

	test("formatComplianceReportAsHtml should generate valid HTML", async () => {
		const mockReport: ComplianceReport = {
			reportPeriod: { start: "2024-01-01", end: "2024-01-31" },
			summary: { totalEvents: 100, uniqueUsers: 5, uniqueEntities: 20 },
			dailySummaries: [],
			topUsers: [],
			actionBreakdown: [],
			entityBreakdown: [],
			securityEvents: [],
			warnings: [],
		};

		const html = formatComplianceReportAsHtml(mockReport);

		// The report is English text, so its numbers are too, whatever the server's language is.
		expect(
			formatComplianceReportAsHtml({
				...mockReport,
				summary: { ...mockReport.summary, totalEvents: 12345 },
			}),
		).toContain("12,345");
		expect(html).toContain("<!DOCTYPE html>");
		expect(html).toContain("Audit Compliance Report");
		expect(html).toContain("100");
		expect(html).toContain("</html>");
	});
});
