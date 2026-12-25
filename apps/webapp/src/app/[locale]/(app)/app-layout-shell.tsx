"use client";

import { useTranslate } from "@tolgee/react";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarHeader,
	SidebarInset,
	SidebarProvider,
} from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";

export function AuthenticatedAppShell() {
	const { t } = useTranslate();
	return (
		<SidebarProvider
			style={
				{
					"--sidebar-width": "16rem",
					"--sidebar-width-icon": "3.5rem",
					"--header-height": "4rem",
				} as React.CSSProperties
			}
		>
			<Sidebar variant="sidebar" collapsible="icon">
				<SidebarHeader>
					<Skeleton className="h-10 w-full" />
				</SidebarHeader>
				<SidebarContent className="px-2 py-4">
					<Skeleton className="h-4 w-20" />
					<Skeleton className="h-9 w-full" />
					<Skeleton className="h-9 w-full" />
					<Skeleton className="h-9 w-5/6" />
					<Skeleton className="mt-4 h-4 w-24" />
					<Skeleton className="h-9 w-full" />
					<Skeleton className="h-9 w-4/5" />
				</SidebarContent>
				<SidebarFooter>
					<Skeleton className="h-10 w-full" />
				</SidebarFooter>
			</Sidebar>
			<SidebarInset
				data-testid="application-shell"
				aria-busy="true"
				aria-label={t(
					"common.loadingRegions.application",
					"Loading application",
				)}
			>
				<header className="box-content flex h-(--header-height) shrink-0 items-center gap-2 border-b bg-card px-4 pt-[env(safe-area-inset-top)] lg:px-6">
					<Skeleton className="size-7" />
					<Skeleton className="h-5 w-36" />
					<Skeleton className="ml-auto h-8 w-24" />
				</header>
				{/* It stands in for every app page, so it has the default width. */}
				<div className="page-standard flex min-h-0 flex-1 flex-col gap-6 overflow-hidden">
					<Skeleton className="h-8 w-48" />
					<Skeleton className="h-5 w-full max-w-2xl" />
					<Skeleton className="min-h-64 w-full flex-1" />
				</div>
			</SidebarInset>
		</SidebarProvider>
	);
}
