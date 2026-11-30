import type { ComplianceText } from "@/lib/compliance-command-center/types";

type Translate = (
	key: string,
	fallback: string,
	params?: Record<string, string | number>,
) => string;

export const COMPLIANCE_COMMAND_CENTER_I18N = {
	sectionAuditEvidence: {
		key: "compliance.commandCenter.sections.auditEvidence.title",
		default: "Audit evidence",
	},
	sectionWorkforceCompliance: {
		key: "compliance.commandCenter.sections.workforceCompliance.title",
		default: "Workforce compliance",
	},
	sectionAccessControls: {
		key: "compliance.commandCenter.sections.accessControls.title",
		default: "Access controls",
	},
	coverageAccessControls: {
		key: "compliance.commandCenter.coverage.accessControls",
		default:
			"Access controls only summarize sensitive audit-log events that are already captured today.",
	},
	coverageAuditEvidence: {
		key: "compliance.commandCenter.coverage.auditEvidence",
		default:
			"Audit evidence uses live audit-export configuration, audit-pack requests, and recent verification results.",
	},
	coverageWorkforceCompliance: {
		key: "compliance.commandCenter.coverage.workforceCompliance",
		default:
			"Workforce compliance uses the last 7 days of work-policy violations and pending exception requests, plus the open findings and acknowledgements of the German statutory monitors (Minijob, short-term employment, working students, on-call work, youth protection and apprentices).",
	},
	factWorkforceStatutoryFindings: {
		key: "compliance.commandCenter.facts.workforce.statutoryFindings",
		default:
			"Statutory findings: {critical} critical, {warning, plural, one {# warning} other {# warnings}}",
	},
	factWorkforceStatutoryAcknowledgements: {
		key: "compliance.commandCenter.facts.workforce.statutoryAcknowledgements",
		default:
			"Statutory acknowledgements: {pending} pending, {stale} invalidated by newer work or shifts",
	},
	factWorkforceStatutoryUnavailable: {
		key: "compliance.commandCenter.facts.workforce.statutoryUnavailable",
		default: "Some statutory monitors could not be loaded.",
	},
	linkStatutoryDomainMinijob: {
		key: "compliance.commandCenter.links.statutoryDomain.minijob",
		default: "Minijob: {count} open",
	},
	linkStatutoryDomainShortTerm: {
		key: "compliance.commandCenter.links.statutoryDomain.short_term",
		default: "Short-term: {count} open",
	},
	linkStatutoryDomainWorkingStudent: {
		key: "compliance.commandCenter.links.statutoryDomain.working_student",
		default: "Working students: {count} open",
	},
	linkStatutoryDomainOnCall: {
		key: "compliance.commandCenter.links.statutoryDomain.on_call",
		default: "On-call: {count} open",
	},
	linkStatutoryDomainYouthApprentice: {
		key: "compliance.commandCenter.links.statutoryDomain.youth_apprentice",
		default: "Youth & apprentices: {count} open",
	},
	linkStatutoryDomainMaternityProtection: {
		key: "compliance.commandCenter.links.statutoryDomain.maternity_protection",
		default: "Maternity protection: {count} open",
	},
	linkStatutoryDomainSundayHolidayRest: {
		key: "compliance.commandCenter.links.statutoryDomain.sunday_holiday_rest",
		default: "Sunday & holiday rest: {count} open",
	},
	linkStatutoryDomainArbzgWorkingTime: {
		key: "compliance.commandCenter.links.statutoryDomain.arbzg_working_time",
		default: "Working-time average: {count} open",
	},
	statutoryReviewsHeading: {
		key: "compliance.commandCenter.sections.workforceCompliance.statutoryReviews",
		default: "Statutory reviews",
	},
	eventAuditEvidenceFailuresDescription: {
		key: "compliance.commandCenter.events.auditEvidenceFailures.description",
		default:
			"Recent failed jobs: {failedRequests}; recent invalid verifications: {invalidVerifications}",
	},
	eventAuditEvidenceFailuresTitle: {
		key: "compliance.commandCenter.events.auditEvidenceFailures.title",
		default: "Audit evidence failures detected",
	},
	eventAuditPackFailureDescription: {
		key: "compliance.commandCenter.events.auditPackFailure.description",
		default: "Recent failed jobs: {failedRequests}",
	},
	eventAuditPackFailureTitle: {
		key: "compliance.commandCenter.events.auditPackFailure.title",
		default: "Audit pack generation failed",
	},
	eventAuditVerificationFailureDescription: {
		key: "compliance.commandCenter.events.auditVerificationFailure.description",
		default: "Recent invalid verifications: {invalidVerifications}",
	},
	eventAuditVerificationFailureTitle: {
		key: "compliance.commandCenter.events.auditVerificationFailure.title",
		default: "Audit verification failed",
	},
	eventPendingExceptionsDescription: {
		key: "compliance.commandCenter.events.pendingExceptions.description",
		default:
			"{count, plural, one {# compliance exception awaits a decision} other {# compliance exceptions await a decision}}",
	},
	eventPendingExceptionsTitle: {
		key: "compliance.commandCenter.events.pendingExceptions.title",
		default: "Compliance exceptions pending",
	},
	eventSensitiveActionDescription: {
		key: "compliance.commandCenter.events.sensitiveAction.description",
		default: "{action} on {entityType}",
	},
	eventSensitiveActionTitle: {
		key: "compliance.commandCenter.events.sensitiveAction.title",
		default: "Sensitive action: {action}",
	},
	eventWorkforceFindingsDescription: {
		key: "compliance.commandCenter.events.workforceFindings.description",
		default:
			"Rest: {restPeriodViolations}, Other policy: {generalPolicyViolations}, Overtime: {overtimeViolations}",
	},
	eventWorkforceFindingsTitle: {
		key: "compliance.commandCenter.events.workforceFindings.title",
		default: "Recent workforce policy findings",
	},
	factAccessLatestSensitiveAction: {
		key: "compliance.commandCenter.facts.access.latestSensitiveAction",
		default: "Latest sensitive action: {action}",
	},
	factAccessLatestSensitiveActionNone: {
		key: "compliance.commandCenter.facts.access.latestSensitiveActionNone",
		default: "Latest sensitive action: none",
	},
	factAccessNoSensitiveEvents: {
		key: "compliance.commandCenter.facts.access.noSensitiveEvents",
		default: "No sensitive control changes were logged in the last 24 hours.",
	},
	factAccessRecentSensitiveEvents: {
		key: "compliance.commandCenter.facts.access.recentSensitiveEvents",
		default: "Recent sensitive events: {count}",
	},
	factAuditActiveSigningKey: {
		key: "compliance.commandCenter.facts.audit.activeSigningKey",
		default: "Active signing key: {fingerprint}",
	},
	factAuditLastSuccessfulAuditPack: {
		key: "compliance.commandCenter.facts.audit.lastSuccessfulAuditPack",
		default: "Last successful audit pack: {timestamp}",
	},
	factAuditMissingSigningKey: {
		key: "compliance.commandCenter.facts.audit.missingSigningKey",
		default: "Signing keys are not configured yet.",
	},
	factAuditNoSuccessfulAuditPack: {
		key: "compliance.commandCenter.facts.audit.noSuccessfulAuditPack",
		default: "No successful audit pack has been recorded yet.",
	},
	factAuditRecentFailedJobs: {
		key: "compliance.commandCenter.facts.audit.recentFailedJobs",
		default: "Recent failed audit-pack jobs: {count}",
	},
	factAuditRecentInvalidVerifications: {
		key: "compliance.commandCenter.facts.audit.recentInvalidVerifications",
		default: "Recent invalid verification attempts: {count}",
	},
	factUnavailableAccessControls: {
		key: "compliance.commandCenter.facts.unavailable.accessControls",
		default: "Access-control events could not be loaded.",
	},
	factUnavailableAuditEvidence: {
		key: "compliance.commandCenter.facts.unavailable.auditEvidence",
		default: "Audit evidence data could not be loaded.",
	},
	factUnavailableWorkforceCompliance: {
		key: "compliance.commandCenter.facts.unavailable.workforceCompliance",
		default: "Workforce compliance data could not be loaded.",
	},
	factWorkforceGeneralPolicyViolations: {
		key: "compliance.commandCenter.facts.workforce.generalPolicyViolations",
		default: "Other policy violations: {count}",
	},
	factWorkforceOvertimeViolations: {
		key: "compliance.commandCenter.facts.workforce.overtimeViolations",
		default: "Overtime violations: {count}",
	},
	factWorkforcePendingExceptions: {
		key: "compliance.commandCenter.facts.workforce.pendingExceptions",
		default: "Pending exceptions: {count}",
	},
	factWorkforceRestPeriodViolations: {
		key: "compliance.commandCenter.facts.workforce.restPeriodViolations",
		default: "Rest-period violations: {count}",
	},
	linkInspectInAuditLog: {
		key: "compliance.commandCenter.links.inspectInAuditLog",
		default: "Inspect in Audit Log",
	},
	linkOpenAuditExport: {
		key: "compliance.commandCenter.links.openAuditExport",
		default: "Open Audit Export",
	},
	linkOpenAuditLog: {
		key: "compliance.commandCenter.links.openAuditLog",
		default: "Open Audit Log",
	},
	linkReviewComplianceExceptions: {
		key: "compliance.commandCenter.links.reviewComplianceExceptions",
		default: "Review compliance exceptions",
	},
	linkReviewPolicyViolations: {
		key: "compliance.commandCenter.links.reviewPolicyViolations",
		default: "Review policy violations",
	},
	linkReviewAuditExport: {
		key: "compliance.commandCenter.links.reviewAuditExport",
		default: "Review audit export",
	},
	sectionAccessControlsCritical: {
		key: "compliance.commandCenter.sections.accessControls.headline.critical",
		default: "Sensitive control changes need review",
	},
	sectionAccessControlsHealthy: {
		key: "compliance.commandCenter.sections.accessControls.headline.healthy",
		default: "No sensitive control changes were logged recently",
	},
	sectionAccessControlsWarning: {
		key: "compliance.commandCenter.sections.accessControls.headline.warning",
		default: "Recent control changes were detected",
	},
	sectionAuditEvidenceCritical: {
		key: "compliance.commandCenter.sections.auditEvidence.headline.critical",
		default: "Audit evidence needs attention",
	},
	sectionAuditEvidenceHealthy: {
		key: "compliance.commandCenter.sections.auditEvidence.headline.healthy",
		default: "Audit evidence signals look healthy",
	},
	sectionAuditEvidenceWarning: {
		key: "compliance.commandCenter.sections.auditEvidence.headline.warning",
		default: "Audit evidence is only partially ready",
	},
	sectionUnavailable: {
		key: "compliance.commandCenter.sections.unavailable.headline",
		default: "Signal temporarily unavailable",
	},
	sectionWorkforceComplianceCritical: {
		key: "compliance.commandCenter.sections.workforceCompliance.headline.critical",
		default: "Workforce policy violations or statutory findings need review",
	},
	sectionWorkforceComplianceHealthy: {
		key: "compliance.commandCenter.sections.workforceCompliance.headline.healthy",
		default: "No recent workforce policy issues or open statutory findings were detected",
	},
	sectionWorkforceComplianceWarning: {
		key: "compliance.commandCenter.sections.workforceCompliance.headline.warning",
		default: "Workforce compliance is drifting",
	},
	statusCritical: {
		key: "compliance.commandCenter.status.critical",
		default: "critical",
	},
	statusHealthy: {
		key: "compliance.commandCenter.status.healthy",
		default: "healthy",
	},
	statusUnavailable: {
		key: "compliance.commandCenter.status.unavailable",
		default: "unavailable",
	},
	statusWarning: {
		key: "compliance.commandCenter.status.warning",
		default: "warning",
	},
	summaryCritical: {
		key: "compliance.commandCenter.summary.critical",
		default: "Critical compliance risks need attention",
	},
	summaryHealthy: {
		key: "compliance.commandCenter.summary.healthy",
		default: "No active issues detected in monitored signals",
	},
	summaryUnavailable: {
		key: "compliance.commandCenter.summary.unavailable",
		default: "Some compliance signals are unavailable",
	},
	summaryWarning: {
		key: "compliance.commandCenter.summary.warning",
		default: "Compliance signals need review",
	},
};

const FALLBACKS = Object.fromEntries(
	Object.values(COMPLIANCE_COMMAND_CENTER_I18N).map((entry) => [entry.key, entry.default]),
);

export const COMPLIANCE_STATUS_I18N = {
	critical: COMPLIANCE_COMMAND_CENTER_I18N.statusCritical,
	healthy: COMPLIANCE_COMMAND_CENTER_I18N.statusHealthy,
	unavailable: COMPLIANCE_COMMAND_CENTER_I18N.statusUnavailable,
	warning: COMPLIANCE_COMMAND_CENTER_I18N.statusWarning,
};

export const COMPLIANCE_SECTION_I18N = {
	auditEvidence: COMPLIANCE_COMMAND_CENTER_I18N.sectionAuditEvidence,
	workforceCompliance: COMPLIANCE_COMMAND_CENTER_I18N.sectionWorkforceCompliance,
	accessControls: COMPLIANCE_COMMAND_CENTER_I18N.sectionAccessControls,
};

export function renderComplianceText(t: Translate, text: ComplianceText) {
	if (typeof text === "string") return text;

	return t(text.key, FALLBACKS[text.key] ?? text.key, text.params);
}
