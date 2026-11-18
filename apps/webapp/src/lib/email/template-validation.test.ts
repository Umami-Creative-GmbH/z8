import { describe, expect, it } from "vitest";
import { createEditorPlainText } from "./editor-plain-text";
import {
	escapeHtml,
	extractTemplateVariables,
	interpolateTemplate,
	sanitizeEmailHtml,
	validateTemplateContent,
} from "./template-validation";

const allowedVariables = [
	{ name: "employeeName", label: "Employee", description: "Employee name", example: "Alex" },
	{
		name: "approvalUrl",
		label: "Approval URL",
		description: "Approval URL",
		example: "https://example.com",
	},
];
const editorStyle = "<style>@media (prefers-color-scheme: dark){li::marker{color:#c4c4c4}}</style>";

describe("email template validation", () => {
	it("extracts variables from subject and body", () => {
		expect(extractTemplateVariables("Hi {{employeeName}}, open {{approvalUrl}}")).toEqual([
			"employeeName",
			"approvalUrl",
		]);
	});

	it("rejects unknown variables", () => {
		const result = validateTemplateContent({
			subject: "Hi {{employeeName}}",
			html: "<p>{{secretToken}}</p>",
			allowedVariables,
		});

		expect(result.success).toBe(false);
		expect(result.errors).toContain("Unknown variable: secretToken");
	});

	it("preserves authored heading case and still rejects a wrongly cased variable", async () => {
		const html = "<h1>REVIEW for {{employeeName}}</h1><h6>Draft {{EMPLOYEENAME}}</h6>";
		const plainText = await createEditorPlainText({ html, text: "" });

		expect(plainText).toContain("REVIEW for {{employeeName}}");
		expect(plainText).toContain("Draft {{EMPLOYEENAME}}");
		expect(
			validateTemplateContent({ subject: "Review due", html, plainText, allowedVariables }).errors,
		).toEqual(["Unknown variable: EMPLOYEENAME"]);
	});

	it("keeps the original generated text when the body has no rich heading", async () => {
		const text = "Intro {{employeeName}}.\n\n  Follow-up copy.";
		await expect(
			createEditorPlainText({ html: "<p>Intro {{employeeName}}.</p>", text }),
		).resolves.toBe(text);
	});

	it("rejects malformed variable syntax", () => {
		const result = validateTemplateContent({
			subject: "Hi {{employeeName}",
			html: "<p>Body</p>",
			allowedVariables,
		});

		expect(result.success).toBe(false);
		expect(result.errors).toContain("Malformed variable placeholder syntax");
	});

	it.each([
		["subject", { subject: "Hi employeeName}}" }],
		["HTML", { html: `${editorStyle}<p>Hi employeeName}}</p>` }],
		["plain text", { plainText: editorStyle }],
	] as const)("rejects unmatched closing braces in the email's %s", (_body, overrides) => {
		const result = validateTemplateContent({
			subject: "Hi {{employeeName}}",
			html: `${editorStyle}<p>Hi {{employeeName}}</p>`,
			allowedVariables,
			...overrides,
		});

		expect(result.errors).toContain("Malformed variable placeholder syntax");
	});

	it("keeps the raw size limit when the editor supplies discarded CSS", () => {
		const result = validateTemplateContent({
			subject: "Hi {{employeeName}}",
			html: `${editorStyle}<p>Hi {{employeeName}}</p>`,
			plainText: "a".repeat(200000),
			allowedVariables,
		});

		expect(result.errors).toContain("HTML body must be 200000 characters or fewer");
	});

	it("escapes interpolated values", () => {
		expect(escapeHtml('<script>alert("x")</script>')).toBe(
			"&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;",
		);
	});

	it("interpolates arrays as comma-separated escaped values", () => {
		expect(
			interpolateTemplate("Categories: {{categories}}", { categories: ["A", "B<script>"] }),
		).toBe("Categories: A, B&lt;script&gt;");
	});

	it("removes executable html before storage or send", () => {
		expect(
			sanitizeEmailHtml(
				'<p onclick="alert(1)">Hi</p><script>alert(1)</script><img src="x" onerror="alert(1)">',
			),
		).toBe('<p>Hi</p><img src="x">');
	});

	it("removes encoded javascript urls", () => {
		expect(sanitizeEmailHtml('<a href="java&#115;cript:alert(1)">Open</a>')).toBe("<a>Open</a>");
	});

	it("removes mixed-case and whitespace javascript urls", () => {
		expect(sanitizeEmailHtml('<a href=" JaVaScRiPt:alert(1)">Open</a>')).toBe("<a>Open</a>");
	});

	it("removes srcdoc iframe content", () => {
		expect(
			sanitizeEmailHtml('<iframe srcdoc="<script>alert(1)</script>"></iframe><p>Safe</p>'),
		).toBe("<p>Safe</p>");
	});

	it("removes svg executable surfaces", () => {
		expect(
			sanitizeEmailHtml('<svg><a onload="alert(1)" href="javascript:alert(1)">x</a></svg>'),
		).toBe("");
	});

	it("removes style url executable content", () => {
		expect(sanitizeEmailHtml('<p style="background-image: url(javascript:alert(1))">Hi</p>')).toBe(
			"<p>Hi</p>",
		);
	});
});
