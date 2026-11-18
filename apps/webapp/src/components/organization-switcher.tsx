"use client";

import {
	IconBuilding,
	IconCheck,
	IconChevronDown,
	IconLoader2,
	IconPlus,
} from "@tabler/icons-react";
import { useTranslate } from "@tolgee/react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { CreateOrganizationDialog } from "@/components/organization/create-organization-dialog";
import { OrganizationLogo } from "@/components/organization/organization-logo";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from "@/components/ui/sidebar";
import { useOrganization } from "@/hooks/use-organization";
import type { UserOrganization } from "@/lib/auth-helpers";
import { saveLastOrganization } from "@/lib/org-persistence";
import { useRouter } from "@/navigation";
import { useOrganizationSettings } from "@/stores/organization-settings-store";

interface OrganizationSwitcherProps {
	organizations: UserOrganization[];
	currentOrganization: UserOrganization | null;
	canCreateOrganizations?: boolean;
}

export function OrganizationSwitcher({
	organizations,
	currentOrganization,
	canCreateOrganizations = false,
}: OrganizationSwitcherProps) {
	const { t } = useTranslate();
	const { refresh } = useRouter();
	const { isMobile } = useSidebar();
	const { refetch: refetchOrganization } = useOrganization();
	const [switching, setSwitching] = useState(false);
	const [createDialogOpen, setCreateDialogOpen] = useState(false);
	const resetOrgSettings = useOrganizationSettings((state) => state.reset);

	function recoverFromSwitchFailure(message?: string) {
		toast.error(
			message ||
				t("organization.switchFailed", "Failed to switch organization"),
		);
		setSwitching(false);
		void refetchOrganization();
	}

	const handleSwitchOrganization = async (organizationId: string) => {
		if (organizationId === currentOrganization?.id) return;

		setSwitching(true);
		// Reset org settings store immediately to show loading state
		resetOrgSettings();

		const response = await fetch("/api/organizations/switch", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ organizationId }),
		}).catch(() => null);

		if (!response) {
			recoverFromSwitchFailure();
			return;
		}

		if (!response.ok) {
			const error = await response.json().catch(() => null);
			if (error?.code === "SSO_REQUIRED" || error?.code === "MFA_REQUIRED") {
				window.location.assign(
					`/init?organizationId=${encodeURIComponent(organizationId)}`,
				);
				return;
			}
			recoverFromSwitchFailure(error?.error);
			return;
		}

		const result = await response.json().catch(() => null);
		if (!result) {
			recoverFromSwitchFailure();
			return;
		}

		// Persist the selected organization for next login
		saveLastOrganization(organizationId);

		if (!result.hasEmployeeRecord) {
			toast.warning(
				t(
					"organization.noEmployeeRecord",
					"You are not set up as an employee in this organization yet.",
				),
			);
		}

		// Full page reload to refetch everything with new organization context
		window.location.reload();
	};

	if (organizations.length === 0) {
		return (
			<SidebarMenu>
				<SidebarMenuItem>
					<SidebarMenuButton size="lg" className="opacity-50">
						<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
							<IconBuilding className="size-4" />
						</div>
						<div className="grid flex-1 text-left text-sm leading-tight">
							<span className="truncate font-semibold">
								{t("organization.noOrganizations", "No Organizations")}
							</span>
							<span className="truncate text-xs">
								{t("organization.joinOrCreate", "Join or create one")}
							</span>
						</div>
					</SidebarMenuButton>
				</SidebarMenuItem>
			</SidebarMenu>
		);
	}

	const activeOrg = currentOrganization || organizations[0];

	return (
		<>
			<SidebarMenu>
				<SidebarMenuItem>
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<SidebarMenuButton
								size="lg"
								aria-label={`${t("organization.switchTo", "Switch Organization")}: ${activeOrg.name}`}
								tooltip={activeOrg.name}
								className="data-[popup-open]:bg-sidebar-accent data-[popup-open]:text-sidebar-accent-foreground"
								disabled={switching}
							>
								<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
									<OrganizationLogo
										logo={activeOrg.logo}
										name={activeOrg.name}
										size="sm"
										fallbackClassName="bg-transparent text-sidebar-primary-foreground"
									/>
								</div>
								<div className="grid flex-1 text-left text-sm leading-tight">
									<span className="truncate font-semibold">
										{activeOrg.name}
									</span>
									<span className="truncate text-xs">
										{activeOrg.memberRole === "owner"
											? t("organization.role.owner", "Owner")
											: activeOrg.memberRole === "admin"
												? t("organization.role.admin", "Admin")
												: t("organization.role.member", "Member")}
									</span>
								</div>
								{switching ? (
									<IconLoader2 className="ml-auto size-4 animate-spin" />
								) : (
									<IconChevronDown className="ml-auto" />
								)}
							</SidebarMenuButton>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							className="w-(--anchor-width) min-w-56 rounded-lg"
							align="start"
							side={isMobile ? "bottom" : "right"}
							sideOffset={4}
						>
							<DropdownMenuLabel className="text-xs text-muted-foreground">
								{t("organization.switchTo", "Switch Organization")}
							</DropdownMenuLabel>
							{organizations.map((org) => (
								<DropdownMenuItem
									key={org.id}
									onClick={() => handleSwitchOrganization(org.id)}
									className="gap-2 p-2"
									disabled={switching}
								>
									<div className="flex size-6 items-center justify-center rounded-sm border">
										<OrganizationLogo
											logo={org.logo}
											name={org.name}
											size="xs"
											className="rounded-sm"
											fallbackClassName="rounded-sm bg-transparent"
										/>
									</div>
									<div className="flex-1">
										<div className="font-medium">{org.name}</div>
										<div className="text-xs text-muted-foreground">
											{org.memberRole}
										</div>
									</div>
									{org.id === activeOrg.id && <IconCheck className="size-4" />}
								</DropdownMenuItem>
							))}
							{canCreateOrganizations && (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										className="gap-2 p-2"
										onClick={() => setCreateDialogOpen(true)}
									>
										<div className="flex size-6 items-center justify-center rounded-md border border-dashed">
											<IconPlus className="size-4" />
										</div>
										<div className="font-medium text-muted-foreground">
											{t("organization.create", "Create Organization")}
										</div>
									</DropdownMenuItem>
								</>
							)}
						</DropdownMenuContent>
					</DropdownMenu>

					<CreateOrganizationDialog
						open={createDialogOpen}
						onOpenChange={setCreateDialogOpen}
						onSuccess={() => refresh()}
					/>
				</SidebarMenuItem>
			</SidebarMenu>

			{switching && typeof document !== "undefined"
				? createPortal(
						<div className="fixed inset-0 z-9999 flex items-center justify-center">
							<div className="absolute inset-0 bg-black/20 backdrop-blur-md" />
							<div className="relative flex flex-col items-center justify-center gap-4 rounded-lg border bg-card/95 px-12 py-8 shadow-2xl backdrop-blur-sm">
								<IconLoader2 className="size-8 animate-spin text-primary" />
								<span className="font-medium text-sm">
									{t("organization.switching", "Switching organization...")}
								</span>
							</div>
						</div>,
						document.body,
					)
				: null}
		</>
	);
}
