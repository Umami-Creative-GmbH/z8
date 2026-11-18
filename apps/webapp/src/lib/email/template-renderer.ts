import type { EmailTemplateKey } from "@/db/schema";
import { createLogger } from "@/lib/logger";
import {
	type EnabledOrganizationEmailTemplate,
	getEnabledOrganizationEmailTemplate,
} from "./template-overrides";
import { getEmailTemplateDefinition } from "./template-registry";
import {
	interpolateTemplate,
	sanitizeEmailHtml,
	validateTemplateContent,
} from "./template-validation";

const logger = createLogger("EmailTemplateRenderer");

export interface RenderOrganizationEmailTemplateInput {
	organizationId?: string;
	templateKey: EmailTemplateKey;
	data: Record<string, unknown>;
	subjectOverride?: string;
	/**
	 * Replaces the registry's default body when no override is enabled: notification
	 * emails pass the shared layout in the recipient language (#1150).
	 */
	renderDefaultHtml?: () => Promise<string>;
}

export interface RenderedOrganizationEmailTemplate {
	subject: string;
	html: string;
	plainText?: string;
	usedOverride: boolean;
}

export async function renderOrganizationEmailTemplate({
	organizationId,
	templateKey,
	data,
	subjectOverride,
	renderDefaultHtml,
}: RenderOrganizationEmailTemplateInput): Promise<RenderedOrganizationEmailTemplate> {
	const definition = getEmailTemplateDefinition(templateKey);
	const defaultTemplate = async (): Promise<RenderedOrganizationEmailTemplate> => ({
		subject: subjectOverride ?? interpolateTemplate(definition.defaultSubject, data),
		html: renderDefaultHtml
			? await renderDefaultHtml()
			: await definition.renderDefault(data as never),
		usedOverride: false,
	});

	if (!organizationId) {
		return defaultTemplate();
	}

	let override: EnabledOrganizationEmailTemplate | null;
	try {
		override = await getEnabledOrganizationEmailTemplate(organizationId, templateKey);
	} catch (error) {
		logger.warn(
			{ error, organizationId, templateKey },
			"Failed to load organization email template override, falling back to default",
		);
		return defaultTemplate();
	}

	if (!override) {
		return defaultTemplate();
	}

	const validation = validateTemplateContent({
		subject: override.subject,
		html: override.html,
		plainText: override.plainText,
		allowedVariables: definition.variables,
	});

	if (!validation.success) {
		logger.warn(
			{ errors: validation.errors, organizationId, templateKey },
			"Invalid organization email template override, falling back to default",
		);
		return defaultTemplate();
	}

	const html = sanitizeEmailHtml(interpolateTemplate(override.html, data));

	if (!html.trim()) {
		logger.warn(
			{ organizationId, templateKey },
			"Organization email template override rendered empty HTML, falling back to default",
		);
		return defaultTemplate();
	}

	return {
		subject: interpolateTemplate(override.subject, data),
		html,
		plainText: override.plainText ? interpolateTemplate(override.plainText, data) : undefined,
		usedOverride: true,
	};
}
