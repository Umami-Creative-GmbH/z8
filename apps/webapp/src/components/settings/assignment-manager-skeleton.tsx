import { Card, CardContent, CardHeader, type CardLayout } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

const SKELETON_CARDS = [1, 2, 3];

/**
 * The loading placeholder of a settings policy assignment manager: three assignment-level cards.
 * Pass `layout="split"` when the loaded cards are split cards.
 */
export function AssignmentManagerSkeleton({ layout }: { layout?: CardLayout } = {}) {
	return (
		<div className="space-y-6">
			{SKELETON_CARDS.map((i) => (
				<Card key={i} layout={layout}>
					<CardHeader>
						<Skeleton className="h-6 w-40" />
						<Skeleton className="h-4 w-64 max-w-full" />
					</CardHeader>
					<CardContent>
						<Skeleton className="h-16 w-full" />
					</CardContent>
				</Card>
			))}
		</div>
	);
}
