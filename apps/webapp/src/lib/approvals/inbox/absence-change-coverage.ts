import type {
	AbsenceChangeKind,
	AbsenceChangeOriginal,
	AbsenceChangeProposal,
} from "@/lib/absences/change-request-types";
import { parseInstant, parsePlainDate } from "@/lib/datetime/temporal-core";
import type { AbsenceCoverageInput, AbsenceCoverageResult } from "./absence-coverage";
export interface AbsenceChangeCoverageInput
	extends Omit<AbsenceCoverageInput, "coverage" | "timezone"> {
	absenceId: string;
	kind: AbsenceChangeKind;
	original: AbsenceChangeOriginal;
	proposed: AbsenceChangeProposal | null;
}
/** Supported logical full-day changes, evaluated with the subject restored on removed dates. */
export function evaluateAbsenceChangeCoverage(
	input: AbsenceChangeCoverageInput,
): AbsenceCoverageResult {
	const unknown = (): AbsenceCoverageResult => ({
		complete: false,
		shortfalls: [],
		limitations: ["unsupported_change_coverage"],
	});
	if (
		(input.kind === "change") !== (input.proposed !== null) ||
		input.proposed?.displacedVacations.length
	)
		return unknown();
	try {
		for (const range of [
			input.original,
			...(input.proposed ? [input.proposed] : []),
		]) {
			if (
				range.startPeriod !== "full_day" ||
				range.endPeriod !== "full_day" ||
				parsePlainDate(range.startDate).until(parsePlainDate(range.endDate))
					.sign < 0
			)
				return unknown();
			if (
				range.canonical &&
				(!parseInstant(range.canonical.startAt).equals(
					parseInstant(`${range.startDate}T00:00:00Z`),
				) ||
					!parseInstant(range.canonical.endAt).equals(
						parseInstant(`${range.endDate}T23:59:59.999Z`),
					))
			)
				return unknown();
		}
	} catch {
		return unknown();
	}
	const inRange = (
		date: string,
		range: { startDate: string; endDate: string },
	) => date >= range.startDate && date <= range.endDate;
	const ranges = [input.original, ...(input.proposed ? [input.proposed] : [])];
	const affected = (date: string) =>
		ranges.some((range) => inRange(date, range));
	const startDate = ranges.map((range) => range.startDate).sort()[0];
	const endDate = ranges
		.map((range) => range.endDate)
		.sort()
		.at(-1);
	if (!startDate || !endDate)
		return {
			complete: false,
			shortfalls: [],
			limitations: ["unsupported_change_coverage"],
		};
	const shifts = input.shifts.filter(
		(row) =>
			row.employeeId !== input.employeeId ||
			affected(row.date) ||
			(row.endTime <= row.startTime &&
				affected(parsePlainDate(row.date).add({ days: 1 }).toString())),
	);
	const subjectPresentOn = [
		...new Set(
			shifts
				.filter(
					(row) =>
						row.employeeId === input.employeeId &&
						(!input.proposed || !inRange(row.date, input.proposed)),
				)
				.map((row) => row.date),
		),
	];
	return evaluateFullDayCoverage({
		...input,
		startDate,
		endDate,
		shifts,
		subjectPresentOn,
		absences: input.absences.filter((row) => row.id !== input.absenceId),
	});
}

interface FullDayCoverageInput
	extends Pick<
		AbsenceCoverageInput,
		"organizationId" | "employeeId" | "shifts" | "rules" | "absences"
	> {
	startDate: string;
	endDate: string;
	/** Full-day dates on which an approved change restores the subject to staffing. */
	subjectPresentOn: readonly string[];
}
const validTime = (value: string) =>
	/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(value);
const sameDay = (row: { startTime: string; endTime: string }) =>
	validTime(row.startTime) &&
	validTime(row.endTime) &&
	row.startTime < row.endTime;
const WEEKDAYS = [
	"monday",
	"tuesday",
	"wednesday",
	"thursday",
	"friday",
	"saturday",
	"sunday",
];
/** A bounded assessment of published same-day shifts, never a reconstruction of requested clocks. */
function evaluateFullDayCoverage(
	input: FullDayCoverageInput,
): AbsenceCoverageResult {
	const subjectPresentOn = new Set(input.subjectPresentOn);
	const result: AbsenceCoverageResult = {
		complete: true,
		shortfalls: [],
		limitations: [],
	};
	const unknown = (reason: string) => {
		result.complete = false;
		if (!result.limitations.includes(reason)) result.limitations.push(reason);
	};
	const affected = input.shifts.filter(
		(row) =>
			row.organizationId === input.organizationId &&
			row.employeeId === input.employeeId &&
			row.date >= input.startDate &&
			row.date <= input.endDate,
	);
	if (!affected.length) unknown("published_shifts_not_verified");
	for (const own of affected) {
		if (!sameDay(own)) {
			unknown("unsupported_shift_interval");
			continue;
		}
		const previousDate = parsePlainDate(own.date)
			.subtract({ days: 1 })
			.toString();
		if (
			input.shifts.some(
				(row) =>
					row.organizationId === input.organizationId &&
					row.subareaId === own.subareaId &&
					(row.date === own.date || row.date === previousDate) &&
					!sameDay(row),
			)
		) {
			unknown("unsupported_shift_interval");
			continue;
		}
		const weekday = WEEKDAYS[parsePlainDate(own.date).dayOfWeek - 1];
		const previousWeekday =
			WEEKDAYS[parsePlainDate(previousDate).dayOfWeek - 1];
		if (
			input.rules.some(
				(rule) =>
					rule.organizationId === input.organizationId &&
					rule.subareaId === own.subareaId &&
					rule.dayOfWeek === previousWeekday &&
					!sameDay(rule),
			)
		) {
			unknown("unsupported_coverage_rule");
			continue;
		}
		const rules = input.rules.filter(
			(rule) =>
				rule.organizationId === input.organizationId &&
				rule.subareaId === own.subareaId &&
				rule.dayOfWeek === weekday,
		);
		if (
			rules.some(
				(rule) =>
					!sameDay(rule) ||
					!Number.isInteger(rule.minimumStaffCount) ||
					rule.minimumStaffCount < 1,
			)
		) {
			unknown("unsupported_coverage_rule");
			continue;
		}
		const peers = input.shifts.filter(
			(row) =>
				row.organizationId === input.organizationId &&
				row.employeeId &&
				(row.employeeId !== input.employeeId ||
					subjectPresentOn.has(own.date)) &&
				row.date === own.date &&
				row.subareaId === own.subareaId,
		);
		const peerIds = new Set(peers.map((peer) => peer.employeeId));
		if (
			input.absences.some(
				(absence) =>
					absence.organizationId === input.organizationId &&
					peerIds.has(absence.employeeId) &&
					absence.startDate <= own.date &&
					absence.endDate >= own.date &&
					(absence.status === "pending" ||
						(absence.status === "approved" &&
							!absence.requiresWorkTime &&
							(absence.startPeriod !== "full_day" ||
								absence.endPeriod !== "full_day"))),
			)
		)
			unknown("colleague_absence_coverage_unverified");
		const points = [
			...new Set([
				own.startTime,
				own.endTime,
				...rules.flatMap((row) => [row.startTime, row.endTime]),
				...peers.flatMap((row) => [row.startTime, row.endTime]),
			]),
		]
			.filter((point) => point >= own.startTime && point <= own.endTime)
			.sort();
		for (let index = 0; index < points.length - 1; index++) {
			const startTime = points[index];
			const endTime = points[index + 1];
			if (!startTime || !endTime) continue;
			const activeRules = rules.filter(
				(rule) => rule.startTime <= startTime && rule.endTime >= endTime,
			);
			if (!activeRules.length) {
				unknown("coverage_rule_gap");
				continue;
			}
			const minimumStaffCount = Math.max(
				...activeRules.map((rule) => rule.minimumStaffCount),
			);
			const absent = new Set(
				input.absences
					.filter(
						(absence) =>
							absence.organizationId === input.organizationId &&
							absence.status === "approved" &&
							!absence.requiresWorkTime &&
							absence.startPeriod === "full_day" &&
							absence.endPeriod === "full_day" &&
							absence.startDate <= own.date &&
							absence.endDate >= own.date,
					)
					.map((absence) => absence.employeeId),
			);
			const staffCount = new Set(
				peers
					.filter(
						(peer) =>
							peer.employeeId !== null &&
							!absent.has(peer.employeeId) &&
							peer.startTime <= startTime &&
							peer.endTime >= endTime,
					)
					.map((peer) => peer.employeeId),
			).size;
			if (
				staffCount < minimumStaffCount &&
				!result.shortfalls.some(
					(row) =>
						row.date === own.date &&
						row.subareaId === own.subareaId &&
						row.startTime === startTime &&
						row.endTime === endTime,
				)
			)
				result.shortfalls.push({
					date: own.date,
					subareaId: own.subareaId,
					startTime,
					endTime,
					minimumStaffCount,
					subareaName:
						activeRules.find((rule) => rule.subareaName)?.subareaName ??
						own.subareaId,
					staffCount,
				});
		}
	}
	return result;
}
