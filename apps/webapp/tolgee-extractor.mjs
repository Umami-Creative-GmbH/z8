/**
 * Custom Tolgee extractor for handling:
 * 1. Re-exported getTranslate from @/tolgee/server
 * 2. Re-exported useTranslate from @tolgee/react
 * 3. Parallelized Promise.all patterns
 * 4. Multi-line t() calls
 * 5. i18n key mapping objects
 * 6. Namespace inference from key prefixes
 * 7. `fooKey` properties whose default sits in a sibling (`foo`, `fooDefault`, `fooFallback`)
 * 8. Defaults bound to a same-file string constant (`t("key", FALLBACK)`)
 *
 * @type {import('@tolgee/cli/extractor').Extractor}
 */

// Map of top-level key prefixes to their namespace
// Must match the NAMESPACE_MAP in scripts/split-translations.mjs
const NAMESPACE_PREFIXES = {
	// common namespace
	accessDenied: "common",
	appSearch: "common",
	workBalance: "common",
	colors: "common",
	common: "common",
	presence: "common",
	employeeSelect: "common",
	generic: "common",
	nav: "common",
	header: "common",
	offline: "common",
	roles: "common",
	status: "common",
	time: "common",
	user: "common",
	table: "common",
	tour: "common",
	validation: "common",
	errors: "common",
	info: "common",
	meta: "common",
	// auth namespace
	auth: "auth",
	profile: "auth",
	sessions: "auth",
	// admin namespace
	admin: "admin",
	analytics: "analytics",
	// approvals namespace
	approvals: "approvals",
	// compliance namespace
	compliance: "compliance",
	// dashboard namespace
	dashboard: "dashboard",
	// calendar namespace
	absences: "calendar",
	calendar: "calendar",
	// timeTracking namespace
	timeTracking: "timeTracking",
	wellness: "timeTracking",
	// reports namespace
	reports: "reports",
	// myRequests namespace
	myRequests: "myRequests",
	// scheduling namespace
	scheduling: "scheduling",
	// setup namespace
	init: "setup",
	setup: "setup",
	// settings namespace
	settings: "settings/generic",
	organization: "organization",
	payroll: "payroll",
	travelExpenses: "travelExpenses",
	vacation: "settings/generic",
	team: "team",
	today: "today",
	webhooks: "webhooks",
	// onboarding namespace
	onboarding: "onboarding",
	// bot namespace
	bot: "bot",
	// emails namespace (mailer only)
	emails: "emails",
};

const NESTED_NAMESPACE_PREFIXES = [
	["settings.enterprise.", "settings/enterprise"],
	["settings.enterpriseIdentitySetup.", "settings/enterprise"],
	["settings.branding.", "settings/enterprise"],
	["settings.apiKeys.", "settings/enterprise"],
	["settings.payrollExport.", "settings/payrollExport"],
	["settings.payrollReadiness.", "settings/payrollExport"],
	["settings.workDiagnostics.", "settings/payrollExport"],
	["settings.scheduledExports.", "settings/scheduledExports"],
	["settings.holidays.", "settings/holidays"],
	["settings.contracts.", "settings/workPolicies"],
	["settings.workPolicies.", "settings/workPolicies"],
	["settings.workSchedules.", "settings/workPolicies"],
	["settings.timeRegulations.", "settings/workPolicies"],
	["settings.vacation.", "settings/vacation"],
	["vacation.", "settings/vacation"],
	["settings.auditExport.", "settings/auditExport"],
	["settings.auditLog.", "settings/auditExport"],
	["settings.demo.", "settings/demo"],
	["settings.demoData.", "settings/demo"],
	["settings.surcharges.", "settings/rules"],
	["settings.workCategories.", "settings/rules"],
	["settings.changePolicies.", "settings/rules"],
	["settings.approvalEscalation.", "settings/rules"],
	["settings.approvalPolicies.", "settings/rules"],
	["settings.absenceCategories.", "settings/rules"],
	["settings.coverageRules.", "settings/rules"],
	["settings.shiftTemplates.", "settings/rules"],
	["settings.employees.", "settings/people"],
	["settings.teams.", "settings/people"],
	["settings.roles.", "settings/people"],
	["settings.permissions.", "settings/people"],
	["settings.inviteCodes.", "settings/people"],
	["settings.pendingMembers.", "settings/people"],
	["settings.employmentHistory.", "settings/people"],
	["settings.employeeGroups.", "settings/people"],
	["settings.managerAssignment.", "settings/people"],
	["settings.skills.", "settings/people"],
	["settings.personnelFiles.", "settings/people"],
	["settings.telegram.", "settings/integrations"],
	["settings.slack.", "settings/integrations"],
	["settings.discord.", "settings/integrations"],
	["settings.teamsNotifications.", "settings/integrations"],
	["settings.calendar.", "settings/integrations"],
	["settings.calendarConnections.", "settings/integrations"],
	["settings.clockodoImport.", "settings/integrations"],
	["settings.clockinImport.", "settings/integrations"],
];

// Must match `defaultNamespace` in tolgee.config.cjs and the runtime default namespace.
// Keys that resolve to no namespace are pulled into root messages/<locale>.json files,
// which the app never loads.
const DEFAULT_NAMESPACE = "common";

// A dotted translation key, optionally namespace-prefixed ("approvals:approvals.title").
// Segments may contain "_" and "-" (e.g. "...employeeOffboardingReview.clock_out").
const KEY_SOURCE = "(?:[a-zA-Z][\\w/-]*:)?[a-zA-Z][\\w-]*(?:\\.[\\w-]+)+";
const KEY_LITERAL = new RegExp(`^${KEY_SOURCE}$`);

/**
 * Infer namespace from a translation key
 * @param {string} keyName - The full key name (e.g., "settings.employees.title")
 * @returns {string|undefined} - The mapped namespace, or undefined when no prefix matches
 */
function inferNamespace(keyName) {
	if (keyName.startsWith("billing.suspended.") || keyName.startsWith("billing.trialBanner.")) {
		return "common";
	}

	if (keyName.startsWith("billing.")) {
		return "billing";
	}

	for (const [prefix, namespace] of NESTED_NAMESPACE_PREFIXES) {
		if (keyName.startsWith(prefix)) {
			return namespace;
		}
	}

	// Get the top-level prefix (first segment before the dot)
	const firstDot = keyName.indexOf(".");
	const prefix = firstDot > 0 ? keyName.substring(0, firstDot) : keyName;
	return NAMESPACE_PREFIXES[prefix];
}

function resolveKeyAndNamespace(keyName, namespace) {
	let finalKeyName = keyName;
	let finalNamespace = namespace;

	if (keyName.includes(":") && !keyName.startsWith("http")) {
		const colonIndex = keyName.indexOf(":");
		const beforeColon = keyName.substring(0, colonIndex);
		if (!beforeColon.includes(".")) {
			finalNamespace = finalNamespace || beforeColon;
			finalKeyName = keyName.substring(colonIndex + 1);
		}
	}

	const inferredNamespace = inferNamespace(finalKeyName);
	return {
		keyName: finalKeyName,
		namespace: finalNamespace || inferredNamespace || DEFAULT_NAMESPACE,
		// True when the namespace came from an explicit "ns:" prefix/option or a known key prefix.
		// Heuristic extractors use this to ignore dotted strings that are not translation keys.
		hasKnownNamespace: Boolean(finalNamespace || inferredNamespace),
	};
}

/**
 * Check if a key is dynamic (contains template literal interpolation)
 * Dynamic keys like `settings.${category}.label` cannot be statically extracted
 * @param {string} keyName - The key to check
 * @returns {boolean} - True if the key is dynamic
 */
function isDynamicKey(keyName) {
	return keyName.includes("${") || keyName.includes("}");
}

/**
 * Test files mock translators with throwaway keys; extracting them would push junk keys
 * (often into the unnamespaced root catalog) and let `sync` treat them as real usage.
 */
function isTestFile(fileName) {
	return /(?:\.test\.[cm]?[jt]sx?|\.fixture\.[cm]?[jt]sx?)$|[\\/]__tests__[\\/]/.test(
		fileName ?? "",
	);
}

export default function extractor(code, fileName) {
	const keys = [];
	const warnings = [];

	if (isTestFile(fileName)) {
		return { keys, warnings };
	}

	// Extract translation keys from properties ending in "Key" (e.g. titleKey: "tour.sidebar.title")
	// These keys are defined in data files and consumed dynamically via t(step.titleKey).
	keys.push(...extractKeyProperties(code));
	keys.push(...extractKeyMappingObjects(code));
	keys.push(...extractKeyFallbackObjects(code));
	keys.push(...extractKeyFallbackTuples(code));
	keys.push(...extractJsxKeyAttributes(code));
	keys.push(...extractNamespacedKeyLiterals(code));

	// Extract all t() calls. There is deliberately no import gate: many helpers receive `t`
	// as a parameter (TFnType, BotTranslateFn, `tolgee.t`, local Translate aliases) and never
	// import a translator. Skipping them made `tolgee sync` delete their keys as unused.
	keys.push(...extractTCalls(code));

	// Extract all <T> components
	keys.push(...extractTComponents(code));

	// A template-literal default (`Hello ${name}`) is interpolated by JS at runtime, but the
	// extractor sees its source text and would push "${name}" to Tolgee as the English copy.
	for (const key of keys) {
		if (key.defaultValue?.includes("${")) {
			key.defaultValue = undefined;
			key.templateDefault = true;
		}
	}

	const uniqueKeys = dedupeKeys(keys);
	for (const key of uniqueKeys) {
		if (key.templateDefault) {
			warnings.push({
				warning: `Template literal default for "${key.keyName}" ignored; use ICU {placeholders}`,
				line: key.line,
			});
		}
	}

	return { keys: uniqueKeys.map(({ templateDefault: _, ...key }) => key), warnings };
}

/**
 * Several extractors can match the same call (e.g. `t("approvals:approvals.title", "Title")` is
 * also a namespaced literal). Keep one entry per namespace and key, preferring one with a default.
 */
function dedupeKeys(keys) {
	const byId = new Map();
	for (const key of keys) {
		const id = `${key.namespace}\u0000${key.keyName}`;
		const existing = byId.get(id);
		if (!existing || (existing.defaultValue === undefined && key.defaultValue !== undefined)) {
			byId.set(id, key);
		}
	}
	return [...byId.values()];
}

/**
 * Find the string value of the first `name: "..."` (or `name="..."` in JSX) inside `source`.
 */
// `names` is in priority order: a `fallback` wins over a display `label` declared before it.
function findStringProperty(source, names, separator) {
	for (const name of names) {
		const match = source.match(new RegExp(`\\b${name}\\s*${separator}\\s*["'\`]`));
		if (match) return extractString(source, match.index + match[0].length - 1)?.value;
	}
	return undefined;
}

function toKeyResult(rawKey, defaultValue, line) {
	const resolved = resolveKeyAndNamespace(rawKey);
	if (!resolved.hasKnownNamespace || isDynamicKey(resolved.keyName)) return undefined;
	return { keyName: resolved.keyName, defaultValue, namespace: resolved.namespace, line };
}

function isKnownKeyLiteral(value) {
	return (
		typeof value === "string" &&
		KEY_LITERAL.test(value) &&
		resolveKeyAndNamespace(value).hasKnownNamespace
	);
}

/**
 * Extract `{ key: "some.key", fallback: "Default" }` entries from lookup tables of any name,
 * e.g. `const PERIOD_TEXT: Record<DayPeriod, { key: string; fallback: string }> = {...}`.
 * The default is read from a sibling `fallback`, `default`, `defaultValue` or `label`.
 */
function extractKeyFallbackObjects(code) {
	const results = [];
	const pattern = new RegExp(`\\bkey\\s*:\\s*(["'])(${KEY_SOURCE})\\1`, "g");

	for (let match = pattern.exec(code); match !== null; match = pattern.exec(code)) {
		const objectStart = code.lastIndexOf("{", match.index);
		// Fallbacks carry ICU placeholders ("Approved by {actor}"), so the object cannot end at
		// the next "}". Losing the default made sync create the key without source text, and
		// the following pull dropped it from every catalog.
		const objectEnd = objectStart >= 0 ? findObjectEnd(code, objectStart) : undefined;
		const objectContent = objectEnd === undefined ? "" : code.slice(objectStart, objectEnd);
		const defaultValue = findStringProperty(
			objectContent,
			["fallback", "default", "defaultValue", "label"],
			":",
		);
		const result = toKeyResult(match[2], defaultValue, getLineNumber(code, match.index));
		if (result) results.push(result);
	}

	return results;
}

/**
 * Extract `["some.key", "Default", ...]` tuples, e.g. message tables consumed as
 * `const [key, fallback] = MESSAGES[code]; t(key, fallback)`.
 */
function extractKeyFallbackTuples(code) {
	const results = [];
	const pattern = new RegExp(`\\[\\s*(["'])(${KEY_SOURCE})\\1\\s*,\\s*(?=["'\`])`, "g");

	for (let match = pattern.exec(code); match !== null; match = pattern.exec(code)) {
		const defaultValue = extractString(code, match.index + match[0].length)?.value;
		// Catalog projections list paths, including whole subtrees. Treating their next
		// path as fallback copy creates a scalar key that collides with its descendants.
		if (isKnownKeyLiteral(defaultValue)) continue;
		const result = toKeyResult(match[2], defaultValue, getLineNumber(code, match.index));
		if (result) results.push(result);
	}

	return results;
}

const KNOWN_NAMESPACES = new Set([
	DEFAULT_NAMESPACE,
	"billing",
	"teamsBot",
	...Object.values(NAMESPACE_PREFIXES),
	...NESTED_NAMESPACE_PREFIXES.map(([, namespace]) => namespace),
]);

/**
 * Extract any string literal carrying an explicit known namespace ("approvals:approvals.title"),
 * e.g. keys passed through local helpers like `text("approvals:approvals.evidence.entry", "Entry")`.
 * A directly following string argument is used as the default.
 */
function extractNamespacedKeyLiterals(code) {
	const results = [];
	const pattern = new RegExp(`(["'])(${KEY_SOURCE})\\1(\\s*,\\s*(?=["'\`]))?`, "g");

	for (let match = pattern.exec(code); match !== null; match = pattern.exec(code)) {
		const namespace = match[2].slice(0, match[2].indexOf(":"));
		if (!match[2].includes(":") || !KNOWN_NAMESPACES.has(namespace)) continue;
		const defaultValue = match[3]
			? extractString(code, match.index + match[0].length)?.value
			: undefined;
		if (isKnownKeyLiteral(defaultValue)) continue;
		const result = toKeyResult(match[2], defaultValue, getLineNumber(code, match.index));
		if (result) results.push(result);
	}

	return results;
}

/**
 * Extract JSX key props such as
 * `<LocalizedLoadingLabel translationKey="common:loading.calendar" fallback="Loading calendar" />`.
 */
function extractJsxKeyAttributes(code) {
	const results = [];
	const pattern = new RegExp(`\\b(\\w*Key)\\s*=\\s*(["'])(${KEY_SOURCE})\\2`, "g");

	for (let match = pattern.exec(code); match !== null; match = pattern.exec(code)) {
		const tagStart = code.lastIndexOf("<", match.index);
		const tagEnd = code.indexOf(">", match.index);
		const attributes = tagStart >= 0 && tagEnd >= 0 ? code.slice(tagStart, tagEnd) : "";
		const defaultValue = findStringProperty(
			attributes,
			["fallback", "defaultValue", `${match[1].slice(0, -3)}Default`],
			"=",
		);
		const result = toKeyResult(match[3], defaultValue, getLineNumber(code, match.index));
		if (result) results.push(result);
	}

	return results;
}

/**
 * Get line number for a position in the code
 */
function getLineNumber(code, position) {
	let line = 1;
	for (let i = 0; i < position && i < code.length; i++) {
		if (code[i] === "\n") line++;
	}
	return line;
}

/**
 * Extract a quoted string starting at position, handling the quote type properly
 * Returns { value, endIndex } or null if not a valid string
 */
function extractString(str, startIndex) {
	const quoteChar = str[startIndex];
	if (quoteChar !== '"' && quoteChar !== "'" && quoteChar !== "`") {
		return null;
	}

	let value = "";
	let i = startIndex + 1;

	while (i < str.length) {
		const char = str[i];

		// Handle escape sequences
		if (char === "\\" && i + 1 < str.length) {
			value += str[i + 1];
			i += 2;
			continue;
		}

		// End of string
		if (char === quoteChar) {
			return { value, endIndex: i };
		}

		value += char;
		i++;
	}

	return null; // Unterminated string
}

/**
 * Find the end (exclusive) of the object opened at `objectStart`, ignoring braces inside
 * strings. Returns undefined when the object is not closed.
 */
function findObjectEnd(code, objectStart) {
	let pos = objectStart + 1;
	let braceCount = 1;
	while (pos < code.length && braceCount > 0) {
		if (code[pos] === "{") braceCount++;
		else if (code[pos] === "}") braceCount--;
		else if (code[pos] === "/" && code[pos + 1] === "/") {
			// A line comment can hold an apostrophe ("// don't") that would open a bogus string.
			const lineEnd = code.indexOf("\n", pos);
			pos = lineEnd < 0 ? code.length : lineEnd;
		} else if (code[pos] === '"' || code[pos] === "'" || code[pos] === "`") {
			const strResult = extractString(code, pos);
			if (strResult) {
				pos = strResult.endIndex;
			}
		}
		pos++;
	}

	return braceCount === 0 ? pos : undefined;
}

/**
 * Parse t() function calls from the entire code (handles multi-line)
 */
function extractTCalls(code) {
	const results = [];
	let i = 0;

	while (i < code.length) {
		// Find 't(' pattern (with word boundary check)
		const tMatch = code.slice(i).match(/\bt\s*\(/);
		if (!tMatch) break;

		const tStart = i + tMatch.index;
		const lineNumber = getLineNumber(code, tStart);
		let pos = tStart + tMatch[0].length;

		// Skip whitespace (including newlines)
		while (pos < code.length && /\s/.test(code[pos])) pos++;

		// Extract key name (first argument)
		const keyResult = extractString(code, pos);
		if (!keyResult) {
			i = tStart + 1;
			continue;
		}

		const keyName = keyResult.value;
		pos = keyResult.endIndex + 1;

		// Skip whitespace
		while (pos < code.length && /\s/.test(code[pos])) pos++;

		let defaultValue;
		let namespace;

		// Check for comma (second argument)
		if (code[pos] === ",") {
			pos++;
			// Skip whitespace
			while (pos < code.length && /\s/.test(code[pos])) pos++;

			// Check if it's a string (simple default) or object
			if (code[pos] === '"' || code[pos] === "'" || code[pos] === "`") {
				const defaultResult = extractString(code, pos);
				if (defaultResult) {
					defaultValue = defaultResult.value;
					pos = defaultResult.endIndex + 1;
				}
			} else if (/[A-Za-z_$]/.test(code[pos])) {
				// t("key", LOAD_FAILED_FALLBACK) with `const LOAD_FAILED_FALLBACK = "..."` in this file
				defaultValue = resolveStaticString(code, pos);
			} else if (code[pos] === "{") {
				// Parse object argument for defaultValue and ns
				const objectStart = pos;
				let braceCount = 1;
				pos++;
				while (pos < code.length && braceCount > 0) {
					if (code[pos] === "{") braceCount++;
					else if (code[pos] === "}") braceCount--;
					else if (code[pos] === '"' || code[pos] === "'" || code[pos] === "`") {
						// Skip over strings inside the object to avoid counting braces in strings
						const strResult = extractString(code, pos);
						if (strResult) {
							pos = strResult.endIndex;
						}
					}
					pos++;
				}
				const objectStr = code.slice(objectStart, pos);

				// Extract defaultValue from object
				const defaultMatch = objectStr.match(/defaultValue\s*:\s*(["'`])/);
				if (defaultMatch) {
					const defaultStart = objectStr.indexOf(defaultMatch[0]) + defaultMatch[0].length - 1;
					const defaultResult = extractString(objectStr, defaultStart);
					if (defaultResult) {
						defaultValue = defaultResult.value;
					}
				}

				// Extract namespace from object
				const nsMatch = objectStr.match(/ns\s*:\s*(["'`])/);
				if (nsMatch) {
					const nsStart = objectStr.indexOf(nsMatch[0]) + nsMatch[0].length - 1;
					const nsResult = extractString(objectStr, nsStart);
					if (nsResult) {
						namespace = nsResult.value;
					}
				}
			}
		}

		const resolved = resolveKeyAndNamespace(keyName, namespace);
		const finalKeyName = resolved.keyName;

		// Skip dynamic keys with template literal interpolation
		if (isDynamicKey(finalKeyName)) {
			i = pos;
			continue;
		}

		results.push({
			keyName: finalKeyName,
			defaultValue,
			namespace: resolved.namespace,
			line: lineNumber,
		});

		i = pos;
	}

	return results;
}

/**
 * Parse <T> component calls from the entire code (handles multi-line)
 */
function extractTComponents(code) {
	const results = [];

	// Match <T with attributes, handling multi-line
	const tComponentRegex = /<T\s+([\s\S]*?)(?:\/>|>)/g;

	for (let match = tComponentRegex.exec(code); match !== null; match = tComponentRegex.exec(code)) {
		const attrs = match[1];
		const lineNumber = getLineNumber(code, match.index);

		// Extract keyName attribute
		const keyNameMatch = attrs.match(/keyName\s*=\s*(["'`])/);
		if (!keyNameMatch) continue;

		const keyStart = attrs.indexOf(keyNameMatch[0]) + keyNameMatch[0].length - 1;
		const keyResult = extractString(attrs, keyStart);
		if (!keyResult) continue;

		let keyName = keyResult.value;
		let namespace;

		const resolved = resolveKeyAndNamespace(keyName, namespace);
		keyName = resolved.keyName;
		namespace = resolved.namespace;

		// Extract defaultValue attribute
		let defaultValue;
		const defaultMatch = attrs.match(/defaultValue\s*=\s*(["'`])/);
		if (defaultMatch) {
			const defaultStart = attrs.indexOf(defaultMatch[0]) + defaultMatch[0].length - 1;
			const defaultResult = extractString(attrs, defaultStart);
			if (defaultResult) {
				defaultValue = defaultResult.value;
			}
		}

		// Extract ns attribute
		const nsMatch = attrs.match(/ns\s*=\s*(["'`])/);
		if (nsMatch) {
			const nsStart = attrs.indexOf(nsMatch[0]) + nsMatch[0].length - 1;
			const nsResult = extractString(attrs, nsStart);
			if (nsResult) {
				namespace = nsResult.value;
			}
		}

		// Skip dynamic keys with template literal interpolation
		if (isDynamicKey(keyName)) {
			continue;
		}

		results.push({
			keyName,
			defaultValue,
			namespace,
			line: lineNumber,
		});
	}

	return results;
}

/**
 * Extract translation keys from i18n key mapping objects
 * Detects patterns like:
 *   const STEP_I18N_KEYS = { foo: "some.translation.key", bar: "another.key" }
 *   const STEP_I18N_KEYS = { foo: { key: "some.key", default: "Default" } }
 *
 * Heuristics:
 * - Variable name contains I18N, KEY, TRANSLATION, etc.
 * - Values look like translation keys (lowercase with dots)
 */
function extractKeyMappingObjects(code) {
	const results = [];

	// Match objects that are likely i18n key maps
	// Look for: variable assignment followed by object with string values
	const objectPattern =
		/(?:export\s+)?(?:const|let|var)\s+(\w*(?:I18N|KEY|TRANSLATION|i18n|key|translation|Keys|KEYS)\w*)\s*(?::\s*[^=]+)?\s*=\s*\{/g;

	for (let match = objectPattern.exec(code); match !== null; match = objectPattern.exec(code)) {
		const objectStart = objectPattern.lastIndex - 1;
		let pos = objectStart + 1;
		let braceCount = 1;

		while (pos < code.length && braceCount > 0) {
			if (code[pos] === "{") braceCount++;
			else if (code[pos] === "}") braceCount--;
			else if (code[pos] === '"' || code[pos] === "'" || code[pos] === "`") {
				const strResult = extractString(code, pos);
				if (strResult) {
					pos = strResult.endIndex;
				}
			}
			pos++;
		}

		if (braceCount !== 0) continue;

		const objectContent = code.slice(objectStart + 1, pos - 1);
		const lineNumber = getLineNumber(code, match.index);
		objectPattern.lastIndex = pos;

		// Pattern 1: Nested objects with { key: "...", default: "..." }
		const nestedPattern =
			/(\w+)\s*:\s*\{\s*key\s*:\s*["']([a-z][a-z0-9A-Z]*(?::[a-z][a-z0-9A-Z]*)?(?:\.[a-z][a-z0-9A-Z]*)*)["']\s*,\s*(?:default|fallback)\s*:\s*["']([^"']+)["']\s*,?\s*\}/g;

		for (
			let nestedMatch = nestedPattern.exec(objectContent);
			nestedMatch !== null;
			nestedMatch = nestedPattern.exec(objectContent)
		) {
			const keyValue = nestedMatch[2];
			const defaultValue = nestedMatch[3];

			const resolved = resolveKeyAndNamespace(keyValue);

			if (resolved.keyName.includes(".") && !isDynamicKey(resolved.keyName)) {
				results.push({
					keyName: resolved.keyName,
					defaultValue,
					namespace: resolved.namespace,
					line: lineNumber,
				});
			}
		}

		// Pattern 2: Simple string values - key: "value" or "key": "value"
		const valuePattern =
			/["']?(\w+)["']?\s*:\s*["']([a-z][a-z0-9A-Z]*(?::[a-z][a-z0-9A-Z]*)?(?:\.[a-z][a-z0-9A-Z]*)*)["']/g;

		for (
			let valueMatch = valuePattern.exec(objectContent);
			valueMatch !== null;
			valueMatch = valuePattern.exec(objectContent)
		) {
			const keyValue = valueMatch[2];

			// Skip if this looks like it's part of a nested object (key: or default:)
			if (valueMatch[1] === "key" || valueMatch[1] === "default") continue;

			const resolved = resolveKeyAndNamespace(keyValue);

			// Only include if it looks like a translation key (has at least one dot) and is not dynamic
			if (resolved.keyName.includes(".") && !isDynamicKey(resolved.keyName)) {
				// Check if we already added this from nested pattern
				const alreadyAdded = results.some(
					(r) => r.keyName === resolved.keyName && r.line === lineNumber,
				);
				if (!alreadyAdded) {
					results.push({
						keyName: resolved.keyName,
						defaultValue: undefined,
						namespace: resolved.namespace,
						line: lineNumber,
					});
				}
			}
		}
	}

	// Also look for arrays of translation keys
	// Pattern: const KEYS = ["some.key", "another.key"]
	const arrayPattern =
		/(?:export\s+)?(?:const|let|var)\s+(\w*(?:I18N|KEY|TRANSLATION|i18n|key|translation|Keys|KEYS)\w*)\s*(?::\s*[^=]+)?\s*=\s*\[([\s\S]*?)\]/g;

	for (let match = arrayPattern.exec(code); match !== null; match = arrayPattern.exec(code)) {
		const arrayContent = match[2];
		const lineNumber = getLineNumber(code, match.index);

		// Extract all string values
		const stringPattern =
			/["']([a-z][a-z0-9A-Z]*(?::[a-z][a-z0-9A-Z]*)?(?:\.[a-z][a-z0-9A-Z]*)*)["']/g;

		for (
			let stringMatch = stringPattern.exec(arrayContent);
			stringMatch !== null;
			stringMatch = stringPattern.exec(arrayContent)
		) {
			const keyValue = stringMatch[1];

			const resolved = resolveKeyAndNamespace(keyValue);

			if (resolved.keyName.includes(".") && !isDynamicKey(resolved.keyName)) {
				results.push({
					keyName: resolved.keyName,
					defaultValue: undefined,
					namespace: resolved.namespace,
					line: lineNumber,
				});
			}
		}
	}

	return results;
}

// `*Key` properties whose dotted values are data paths, not translation keys
// (TanStack Table's `accessorKey: "user.name"` would otherwise become a junk key).
const NON_TRANSLATION_KEY_PROPERTIES = new Set([
	"accessorKey",
	"cacheKey",
	"idempotencyKey",
	"queryKey",
	"storageKey",
]);

/**
 * Extract translation keys from properties whose names end with "Key"
 * (e.g. titleKey: "tour.sidebar.title", descriptionKey: "tour.sidebar.description").
 * This handles data-driven patterns where keys are stored in objects/arrays
 * and later passed to t() dynamically.
 *
 * The default comes from a sibling property of the same object (see `findSiblingDefault`).
 * A key extracted without one is created empty by `tolgee sync`, and the next pull omits it,
 * so every locale shows the English code fallback.
 */
function extractKeyProperties(code) {
	const results = [];
	// Match properties like: titleKey: "some.dotted.key" or descriptionKey: 'some.dotted.key'
	const pattern = new RegExp(`(\\w+Key)\\s*:\\s*["'](${KEY_SOURCE})["']`, "g");

	for (let match = pattern.exec(code); match !== null; match = pattern.exec(code)) {
		const keyValue = match[2];

		// Must have at least one dot to be a translation key
		if (!keyValue.includes(".") || isDynamicKey(keyValue)) continue;
		if (NON_TRANSLATION_KEY_PROPERTIES.has(match[1])) continue;

		const resolved = resolveKeyAndNamespace(keyValue);
		const defaultValue = findSiblingDefault(code, match.index, match[1]);

		results.push({
			keyName: resolved.keyName,
			defaultValue,
			namespace: resolved.namespace,
			line: getLineNumber(code, match.index),
		});
	}

	return results;
}

/**
 * Read the default for a `fooKey` property from a sibling property of the same object, in
 * priority order: `fooDefault`, `fooFallback`, `fallbackFoo`, `defaultFoo`, then `foo` itself
 * (`{ title: "Time", titleKey: "...title" }`). When `fooKey` is the object's only `*Key`
 * property, a generic `fallback`, `defaultValue` or `default` sibling also counts.
 * Only properties of the object itself are considered, never those of nested objects.
 */
function findSiblingDefault(code, keyPosition, keyPropertyName) {
	const object = findEnclosingObject(code, keyPosition);
	if (!object) return undefined;

	const properties = readTopLevelProperties(code, object.start, object.end);
	const prefix = keyPropertyName.slice(0, -3);
	const capitalized = prefix[0].toUpperCase() + prefix.slice(1);
	const candidates = [
		`${prefix}Default`,
		`${prefix}Fallback`,
		`fallback${capitalized}`,
		`default${capitalized}`,
		prefix,
	];
	const keyProperties = [...properties.keys()].filter(
		(name) => /\wKey$/.test(name) && !NON_TRANSLATION_KEY_PROPERTIES.has(name),
	);
	if (keyProperties.length === 1) candidates.push("fallback", "defaultValue", "default");

	for (const name of candidates) {
		const valueStart = properties.get(name);
		if (valueStart === undefined) continue;
		const value = resolveStaticString(code, valueStart);
		// An interpolated sibling (`title: \`Break - ${duration}\``) is a computed display value,
		// not ICU copy, so it is skipped like any other computed expression.
		if (value !== undefined && !value.includes("${")) return value;
	}
	return undefined;
}

/**
 * Find the innermost object literal that contains `position`. Closed objects that end before
 * the position (e.g. `meta: { a: 1 }, titleKey: ...`) are skipped.
 */
function findEnclosingObject(code, position) {
	for (
		let start = code.lastIndexOf("{", position);
		start >= 0;
		start = code.lastIndexOf("{", start - 1)
	) {
		const end = findObjectEnd(code, start);
		if (end !== undefined && end > position) return { start, end };
	}
	return undefined;
}

/**
 * Map each property declared directly in the object `code[start, end)` to the index where its
 * value starts. A shorthand property (`{ titleDefault }`) maps to its own name's index.
 */
function readTopLevelProperties(code, start, end) {
	const properties = new Map();
	const identifier = /[A-Za-z_$][\w$]*/y;
	let depth = 0;
	let expectName = false;

	for (let i = start; i < end; i++) {
		const char = code[i];
		if (char === "/" && (code[i + 1] === "/" || code[i + 1] === "*")) {
			const close = code[i + 1] === "/" ? "\n" : "*/";
			const commentEnd = code.indexOf(close, i + 2);
			i = commentEnd < 0 ? end : commentEnd + close.length - 1;
			continue;
		}
		if (char === '"' || char === "'" || char === "`") {
			const str = extractString(code, i);
			if (str) i = str.endIndex;
			expectName = false;
			continue;
		}
		if (char === "{" || char === "[" || char === "(") {
			depth++;
			expectName = depth === 1;
			continue;
		}
		if (char === "}" || char === "]" || char === ")") {
			depth--;
			continue;
		}
		if (depth !== 1 || /\s/.test(char)) continue;
		if (char === ",") {
			expectName = true;
			continue;
		}
		if (!expectName) continue;
		expectName = false;

		identifier.lastIndex = i;
		const name = identifier.exec(code)?.[0];
		if (!name) continue;

		let next = i + name.length;
		while (next < end && /\s/.test(code[next])) next++;
		if (code[next] === ":") {
			let valueStart = next + 1;
			while (valueStart < end && /\s/.test(code[valueStart])) valueStart++;
			properties.set(name, valueStart);
		} else if (code[next] === "," || code[next] === "}") {
			properties.set(name, i);
		}
		i += name.length - 1;
	}

	return properties;
}

/**
 * Read a static string at `position`: a string literal, or an identifier bound once in this
 * file to a string literal (`const titleDefault = "Automatically clocked out";`).
 * Anything computed (calls, member access, concatenation, `.join()`) yields undefined.
 */
function resolveStaticString(code, position) {
	const literal = extractString(code, position);
	if (literal) return literal.value;

	const identifier = /^[A-Za-z_$][\w$]*(?=\s*[,)}\n])/.exec(code.slice(position, position + 200));
	return identifier ? resolveConstString(code, identifier[0]) : undefined;
}

function resolveConstString(code, name) {
	const declaration = new RegExp(
		`(?<![\\w$.])const\\s+${name.replaceAll("$", "\\$")}\\s*(?::\\s*string\\s*)?=\\s*(?=["'\`])`,
		"g",
	);
	const matches = [...code.matchAll(declaration)];
	if (matches.length !== 1) return undefined;

	const valueStart = matches[0].index + matches[0][0].length;
	const literal = extractString(code, valueStart);
	if (!literal) return undefined;
	// Reject `const x = "a" + b` and similar: the literal must be the whole initializer.
	const rest = code.slice(literal.endIndex + 1, literal.endIndex + 40);
	return /^[ \t]*(?:as\s+const\s*)?(?:;|\r?\n|$)/.test(rest) ? literal.value : undefined;
}
