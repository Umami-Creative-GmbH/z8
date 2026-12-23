"use client";

import { IconCheck, IconCopy, IconRefresh } from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useLocale } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { useUserTimezone } from "@/components/providers/user-preferences-provider";
import {
	ActionPanel,
	ActionPanelBody,
	ActionPanelContent,
	ActionPanelDescription,
	ActionPanelFooter,
	ActionPanelHeader,
	ActionPanelTitle,
} from "@/components/ui/action-panel";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

interface Domain {
	id: string;
	domain: string;
	domainVerified: boolean;
	verificationToken: string | null;
	verificationTokenExpiresAt: Date | null;
}

interface DomainVerificationDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	domain: Domain | null;
	/** The installation's platform domain, which a customer's subdomain points to. */
	platformDomain: string;
	onVerify: (domainId: string) => Promise<void>;
	onRegenerateToken: (domainId: string) => Promise<void>;
	isVerifying: boolean;
}

export function DomainVerificationDialog({
	open,
	onOpenChange,
	domain,
	platformDomain,
	onVerify,
	onRegenerateToken,
	isVerifying,
}: DomainVerificationDialogProps) {
	const { t } = useTranslate();
	const locale = useLocale();
	const timezone = useUserTimezone();
	const [copiedField, setCopiedField] = useState<string | null>(null);
	const [isRegenerating, setIsRegenerating] = useState(false);

	if (!domain) return null;

	const txtRecordName = `_z8-verify.${domain.domain}`;
	const txtRecordValue = domain.verificationToken || "";

	const copyToClipboard = async (text: string, field: string) => {
		await navigator.clipboard.writeText(text);
		setCopiedField(field);
		toast.success(t("settings.enterprise.domains.copiedToClipboard", "Copied to clipboard"));
		setTimeout(() => setCopiedField(null), 2000);
	};

	const handleRegenerateToken = async () => {
		setIsRegenerating(true);
		await onRegenerateToken(domain.id).catch(() => undefined);
		setIsRegenerating(false);
	};

	const isExpired =
		domain.verificationTokenExpiresAt && new Date() > new Date(domain.verificationTokenExpiresAt);

	return (
		<ActionPanel open={open} onOpenChange={onOpenChange}>
			<ActionPanelContent size="wide">
				<ActionPanelHeader>
					<ActionPanelTitle>
						{t("settings.enterprise.domains.verifyOwnership", "Verify Domain Ownership")}
					</ActionPanelTitle>
					<ActionPanelDescription>
						{t(
							"settings.enterprise.domains.verifyOwnershipDescription",
							"Add a DNS TXT record to verify ownership of {domain}",
							{ domain: domain.domain },
						)}
					</ActionPanelDescription>
				</ActionPanelHeader>

				<ActionPanelBody className="space-y-4">
					{isExpired && (
						<Alert variant="destructive">
							<AlertTitle>
								{t("settings.enterprise.domains.tokenExpired", "Token Expired")}
							</AlertTitle>
							<AlertDescription>
								{t(
									"settings.enterprise.domains.tokenExpiredDescription",
									"The verification token has expired. Please regenerate a new token.",
								)}
							</AlertDescription>
						</Alert>
					)}

					<div className="space-y-4">
						<div>
							<p className="text-sm font-medium mb-2">
								{t(
									"settings.enterprise.domains.txtRecordInstruction",
									"Add the following TXT record to your DNS:",
								)}
							</p>
							<div className="space-y-3">
								<div className="bg-muted p-3 rounded-md">
									<div className="flex items-center justify-between mb-1">
										<span className="text-xs text-muted-foreground">
											{t("settings.enterprise.domains.nameHost", "Name / Host")}
										</span>
										<Button
											variant="ghost"
											size="sm"
											onClick={() => copyToClipboard(txtRecordName, "name")}
										>
											{copiedField === "name" ? (
												<IconCheck className="size-4" />
											) : (
												<IconCopy className="size-4" />
											)}
										</Button>
									</div>
									<code className="text-sm font-mono break-all">{txtRecordName}</code>
								</div>

								<div className="bg-muted p-3 rounded-md">
									<div className="flex items-center justify-between mb-1">
										<span className="text-xs text-muted-foreground">
											{t("settings.enterprise.domains.value", "Value")}
										</span>
										<Button
											variant="ghost"
											size="sm"
											onClick={() => copyToClipboard(txtRecordValue, "value")}
										>
											{copiedField === "value" ? (
												<IconCheck className="size-4" />
											) : (
												<IconCopy className="size-4" />
											)}
										</Button>
									</div>
									<code className="text-sm font-mono break-all">{txtRecordValue}</code>
								</div>
							</div>
						</div>

						<p className="break-words text-sm">
							{t(
								"settings.enterprise.domains.routingInstruction",
								"For a subdomain, add a CNAME record pointing {domain} to {target}. For an apex domain, add an A record pointing to the Z8 load balancer IP. Turn off CDN proxying for this record.",
								{ domain: domain.domain, target: platformDomain },
							)}
						</p>

						<Alert>
							<AlertTitle>
								{t("settings.enterprise.domains.dnsPropagation", "DNS Propagation")}
							</AlertTitle>
							<AlertDescription>
								{t(
									"settings.enterprise.domains.dnsPropagationDescription",
									'DNS changes can take up to 48 hours to propagate, though they often complete within a few minutes. You can click "Verify" once you have added the TXT record.',
								)}
							</AlertDescription>
						</Alert>

						{domain.verificationTokenExpiresAt && !isExpired && (
							<p className="text-sm text-muted-foreground">
								{t("settings.enterprise.domains.tokenExpires", "Token expires: {date}", {
									date: Intl.DateTimeFormat(locale, {
										dateStyle: "medium",
										timeZone: timezone,
									}).format(domain.verificationTokenExpiresAt),
								})}
							</p>
						)}
					</div>
				</ActionPanelBody>

				<ActionPanelFooter className="flex-col sm:flex-row gap-2">
					<Button variant="outline" onClick={handleRegenerateToken} disabled={isRegenerating}>
						<IconRefresh className="mr-2 size-4" />
						{isRegenerating
							? t("settings.enterprise.domains.regenerating", "Regenerating…")
							: t("settings.enterprise.domains.regenerateToken", "Regenerate Token")}
					</Button>
					<Button onClick={() => onVerify(domain.id)} disabled={isVerifying || !!isExpired}>
						{isVerifying
							? t("settings.enterprise.domains.verifying", "Verifying…")
							: t("settings.enterprise.domains.verifyDomain", "Verify Domain")}
					</Button>
				</ActionPanelFooter>
			</ActionPanelContent>
		</ActionPanel>
	);
}
