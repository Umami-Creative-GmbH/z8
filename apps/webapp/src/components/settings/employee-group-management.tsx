"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import { getEmployeeGroups } from "@/app/[locale]/(app)/settings/approval-policies/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { useGuardedApprovalRead } from "./approval-settings/approval-capability";
import { ApprovalCapabilityBoundary } from "./approval-settings/approval-capability-boundary";
import { useApprovalReadKey } from "./approval-settings/approval-task";

const employeeGroupQueryKey = (organizationId: string) =>
	["approval-policy-employee-groups", organizationId] as const;

type EmployeeGroupData = Extract<
	Awaited<ReturnType<typeof getEmployeeGroups>>,
	{ success: true }
>["data"][number];

interface EmployeeGroupManagementProps {
	organizationId: string;
}

function groupMemberCount(group: EmployeeGroupData) {
	return group.members.length;
}

export function EmployeeGroupManagement({ organizationId }: EmployeeGroupManagementProps) {
	return (
		<ApprovalCapabilityBoundary capability="policies" scope={organizationId}>
			<EmployeeGroupPanel organizationId={organizationId} />
		</ApprovalCapabilityBoundary>
	);
}

function EmployeeGroupPanel({ organizationId }: EmployeeGroupManagementProps) {
	const { t } = useTranslate();
	const readKey = useApprovalReadKey();
	const read = useGuardedApprovalRead();
	const { data, isLoading, isError, refetch, isFetching } = useQuery({
		queryKey: [...employeeGroupQueryKey(organizationId), readKey],
		queryFn: () => read(getEmployeeGroups),
	});
	const groups = data || [];

	return (
		<Card>
			<CardHeader>
				<CardTitle>{t("settings.employeeGroups.title", "Employee Groups")}</CardTitle>
				<CardDescription>
					{t(
						"settings.employeeGroups.description",
						"Reusable employee cohorts for policies that need group-specific approval chains.",
					)}
				</CardDescription>
			</CardHeader>
			<CardContent>
				{isError ? (
					<div
						role="alert"
						className="mb-4 flex flex-wrap items-center gap-3 text-sm text-destructive"
					>
						{t("settings.employeeGroups.loadFailed", "Employee groups could not be loaded.")}
						<Button variant="outline" disabled={isFetching} onClick={() => void refetch()}>
							{t("common.retry", "Retry")}
						</Button>
					</div>
				) : null}
				{isLoading ? (
					<div className="py-6 text-sm text-muted-foreground">
						{t("settings.employeeGroups.loading", "Loading employee groups…")}
					</div>
				) : isError && !data ? (
					<output className="block py-6 text-sm text-destructive">
						{t("settings.employeeGroups.loadFailed", "Employee groups could not be loaded.")}
					</output>
				) : groups.length === 0 ? (
					<div className="py-6 text-sm text-muted-foreground">
						{t(
							"settings.employeeGroups.empty",
							"No employee groups configured yet. Groups can be used as policy conditions once created.",
						)}
					</div>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead className="min-w-0">{t("common.name", "Name")}</TableHead>
								<TableHead className="min-w-0">{t("common.description", "Description")}</TableHead>
								<TableHead>{t("settings.employeeGroups.members", "Members")}</TableHead>
								<TableHead>{t("settings.employeeGroups.status", "Status")}</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{groups.map((group) => (
								<TableRow key={group.id}>
									<TableCell className="min-w-0 max-w-[16rem] font-medium">
										<div className="truncate" title={group.name}>
											{group.name}
										</div>
									</TableCell>
									<TableCell className="min-w-0 max-w-[24rem]">
										<div className="break-words" title={group.description || undefined}>
											{group.description || "-"}
										</div>
									</TableCell>
									<TableCell>{groupMemberCount(group)}</TableCell>
									<TableCell>
										<Badge variant={group.isActive ? "default" : "outline"}>
											{group.isActive
												? t("settings.employeeGroups.status.active", "Active")
												: t("settings.employeeGroups.status.inactive", "Inactive")}
										</Badge>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	);
}
