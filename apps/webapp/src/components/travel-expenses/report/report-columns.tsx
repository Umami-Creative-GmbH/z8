import type { ReactNode } from "react";

/**
 * The columns of an expense report page: the expenses, with totals, settlement or the
 * submit step in a side column when the page has room. Stacked, and for keyboard and
 * screen reader users, the order is always expenses, side, after.
 */
export function ReportColumns({
	children,
	side,
	after,
}: {
	children: ReactNode;
	side: ReactNode;
	/** What follows the expenses, such as the history. */
	after?: ReactNode;
}) {
	return (
		<div className="grid items-start gap-4 @5xl/main:grid-cols-[minmax(0,1fr)_20rem] @5xl/main:grid-rows-[auto_1fr] @5xl/main:gap-x-6">
			<div className="min-w-0 space-y-4">{children}</div>
			<div className="min-w-0 space-y-4 @5xl/main:col-start-2 @5xl/main:row-span-2 @5xl/main:row-start-1">
				{side}
			</div>
			{after ? <div className="min-w-0 space-y-4">{after}</div> : null}
		</div>
	);
}
