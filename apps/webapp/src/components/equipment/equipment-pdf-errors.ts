/** Show each code point beside its character so people can look for either. */
export function unprintableCharacters(codePoints: unknown) {
	if (!Array.isArray(codePoints)) return "";
	return codePoints
		.flatMap((code) => {
			const value = typeof code === "string" ? Number.parseInt(code.replace(/^U\+/, ""), 16) : NaN;
			return Number.isInteger(value) && value <= 0x10ffff
				? [`${String.fromCodePoint(value)} (${code})`]
				: [];
		})
		.join(", ");
}
