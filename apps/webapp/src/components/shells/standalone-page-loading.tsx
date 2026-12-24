import { LoadingRegion } from "@/components/ui/loading-region";
import { pageSafeAreaPaddingClassName } from "@/components/ui/safe-area";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** A full-screen fallback for pages outside the app frame. `className` bounds its content. */
export function StandalonePageLoading({ className }: { className: string }) {
	return (
		<LoadingRegion
			className={`flex min-h-svh justify-center bg-background px-4 sm:px-8 ${pageSafeAreaPaddingClassName}`}
			label={{ labelKey: "common.loading", labelDefault: "Loading..." }}
		>
			<div className={cn("w-full space-y-6 py-10", className)}>
				<Skeleton aria-hidden="true" className="h-8 w-56 max-w-full" />
				<Skeleton aria-hidden="true" className="h-4 w-full max-w-96" />
				<Skeleton aria-hidden="true" className="h-64 w-full rounded-xl" />
			</div>
		</LoadingRegion>
	);
}
