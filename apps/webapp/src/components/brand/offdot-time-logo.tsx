import type { SVGProps } from "react";

export type OffdotTimeLogoVariant = "full" | "medium" | "short";

interface OffdotTimeLogoProps extends SVGProps<SVGSVGElement> {
	variant?: OffdotTimeLogoVariant;
}

const ACCENT = "#7057FF";

export function OffdotTimeLogo({
	variant = "full",
	...props
}: OffdotTimeLogoProps) {
	if (variant === "short") {
		return (
			<svg
				aria-label="offdot.time"
				role="img"
				viewBox="0 0 97 140"
				xmlns="http://www.w3.org/2000/svg"
				{...props}
			>
				<g transform="translate(4 4) scale(1)">
					<circle cx="13.5" cy="116" fill={ACCENT} r="13.5" />
					<g transform="translate(30 0) scale(1)">
						<path
							d="M13 12H34V40H58V58H34V94Q34 110 49 110H59V129H45Q13 129 13 97V58H0V40H13Z"
							fill="currentColor"
							fillRule="evenodd"
						/>
					</g>
				</g>
			</svg>
		);
	}

	if (variant === "medium") {
		return (
			<svg
				aria-label="offdot.time"
				role="img"
				viewBox="0 0 370 140"
				xmlns="http://www.w3.org/2000/svg"
				{...props}
			>
				<g transform="translate(4 4) scale(1)">
					<circle cx="13.5" cy="116" fill={ACCENT} r="13.5" />
					<g transform="translate(30 0) scale(1)">
						<path
							d="M13 12H34V40H58V58H34V94Q34 110 49 110H59V129H45Q13 129 13 97V58H0V40H13Z"
							fill="currentColor"
							fillRule="evenodd"
						/>
					</g>
					<g transform="translate(99 0) scale(1)">
						<path
							d="M0 40H21V129H0Z"
							fill="currentColor"
							fillRule="evenodd"
						/>
						<circle cx="10.5" cy="13" fill="currentColor" r="12.7" />
					</g>
					<g transform="translate(132 0) scale(1)">
						<path
							d="M0 40H20V51C25 43 34 38 46 38C59 38 68 43 73 53C79 44 89 38 102 38C122 38 133 51 133 73V129H112V76C112 63 106 57 95 57C84 57 77 65 77 78V129H56V76C56 63 50 57 39 57C28 57 21 65 21 78V129H0Z"
							fill="currentColor"
							fillRule="evenodd"
						/>
					</g>
					<g transform="translate(273 0) scale(1)">
						<path
							d="M88 91H21C23 105 33 113 46 113Q62 113 68 102H88C83 121 66 131 46 131C19 131 0 112 0 84.5C0 58 19 38 45 38C72 38 89 57 89 82Q89 87 88 91ZM21 76H68C66 64 58 56 45 56C33 56 24 63 21 76Z"
							fill="currentColor"
							fillRule="evenodd"
						/>
					</g>
				</g>
			</svg>
		);
	}

	return (
		<svg
			aria-label="offdot.time"
			role="img"
			viewBox="0 0 835 140"
			xmlns="http://www.w3.org/2000/svg"
			{...props}
		>
			<path
				d="M91.31513 67.77477A46 46 0 1 1 70.22523 46.68487A18.85245 18.85245 0 0 0 91.31513 67.77477ZM27.37705 88A22.62295 22.62295 0 1 1 72.62295 88A22.62295 22.62295 0 1 1 27.37705 88Z M108 133V39C108 17 120 6 142 6H152V27H145Q132 27 132 40V44H156V39C156 17 168 6 190 6H201V27H193Q180 27 180 40V44H199V65H180V133H156V65H132V133Z M272 5H296V133H273V122C267 130 257 135 244 135C218 135 200 115 200 88.5C200 62 218 42 244 42C256 42 266 47 272 55ZM272 88.5C272 74.5 262 64 248.5 64C235 64 225 74.5 225 88.5C225 102.5 235 113 248.5 113C262 113 272 102.5 272 88.5Z M304 88A46 46 0 1 1 396 88A46 46 0 1 1 304 88ZM327.3 88A22.7 22.7 0 1 1 372.7 88A22.7 22.7 0 1 1 327.3 88Z M411 16H435V44H459V65H435V97Q435 112 450 112H459V133H445Q411 133 411 100V65H398V44H411Z M512 16H533V44H557V62H533V98Q533 114 548 114H558V133H544Q512 133 512 101V62H499V44H512Z M568 44H589V133H568Z M565.8 17A12.7 12.7 0 1 1 591.2 17A12.7 12.7 0 1 1 565.8 17Z M601 44H621V55C626 47 635 42 647 42C660 42 669 47 674 57C680 48 690 42 703 42C723 42 734 55 734 77V133H713V80C713 67 707 61 696 61C685 61 678 69 678 82V133H657V80C657 67 651 61 640 61C629 61 622 69 622 82V133H601Z M830 95H763C765 109 775 117 788 117Q804 117 810 106H830C825 125 808 135 788 135C761 135 742 116 742 88.5C742 62 761 42 787 42C814 42 831 61 831 86Q831 91 830 95ZM763 80H810C808 68 800 60 787 60C775 60 766 67 763 80Z"
				fill="currentColor"
				fillRule="evenodd"
			/>
			<path
				d="M76.10597 49.07436A12.81967 12.81967 0 1 1 101.74531 49.07436A12.81967 12.81967 0 1 1 76.10597 49.07436Z M469 120A13.5 13.5 0 1 1 496 120A13.5 13.5 0 1 1 469 120Z"
				fill={ACCENT}
			/>
		</svg>
	);
}
