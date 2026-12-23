/* @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { Activity, Suspense, use } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { BrandColorStyle } from "./brand-color-style";
import { BrandColors } from "./brand-colors";

const RED = "html:root{--primary:#ff0000}";
const BLUE = "html:root{--primary:#0000ff}";

const brandStyle = () => document.querySelector<HTMLStyleElement>("style[data-brand-colors]");

function Route({ visible, css = RED }: { visible: boolean; css?: string }) {
	return (
		<Activity mode={visible ? "visible" : "hidden"}>
			<BrandColorStyle css={css} />
		</Activity>
	);
}

afterEach(() => {
	cleanup();
	document.body.replaceChildren();
});

describe("BrandColorStyle", () => {
	it("applies in server HTML and stays applied through hydration", async () => {
		const container = document.createElement("div");
		container.innerHTML = renderToString(<BrandColorStyle css={RED} />);
		document.body.append(container);
		expect(brandStyle()?.hasAttribute("media")).toBe(false);
		expect(brandStyle()?.textContent).toBe(RED);

		const root = await act(async () => hydrateRoot(container, <BrandColorStyle css={RED} />));
		expect(brandStyle()?.media).toBe("all");
		await act(async () => root.unmount());
		expect(brandStyle()).toBeNull();
	});

	it("stays applied when the colors change", () => {
		const { rerender } = render(<BrandColorStyle css={RED} />);
		rerender(<BrandColorStyle css={BLUE} />);
		expect(brandStyle()?.textContent).toBe(BLUE);
		expect(brandStyle()?.media).toBe("all");
	});

	it("is off while its route is hidden and on again when the route returns", () => {
		const { rerender } = render(<Route visible />);
		rerender(<Route visible={false} />);
		expect(brandStyle()?.media).toBe("not all");
		rerender(<Route visible={false} css={BLUE} />);
		expect(brandStyle()?.media).toBe("not all");
		rerender(<Route visible css={BLUE} />);
		expect(brandStyle()?.media).toBe("all");
	});

	it("stays off when it first loads after its route was hidden", async () => {
		let finishLoading = (_css: string) => {};
		const loading = new Promise<string>((resolve) => {
			finishLoading = resolve;
		});
		const Late = () => <BrandColorStyle css={use(loading)} />;
		const route = (visible: boolean) => (
			<Activity mode={visible ? "visible" : "hidden"}>
				<Suspense fallback={null}>
					<Late />
				</Suspense>
			</Activity>
		);
		const { rerender } = render(route(true));
		expect(brandStyle()).toBeNull();

		rerender(route(false));
		await act(async () => finishLoading(RED));
		expect(brandStyle()?.media).toBe("not all");

		await act(async () => rerender(route(true)));
		expect(brandStyle()?.media).toBe("all");
	});
});

describe("BrandColors", () => {
	it("renders a style only for usable colors", () => {
		const { rerender } = render(<BrandColors branding={null} />);
		expect(brandStyle()).toBeNull();
		rerender(<BrandColors branding={{ primaryColor: "#f00", accentColor: null }} />);
		expect(brandStyle()?.textContent).toContain("--primary:#ff0000");
		expect(brandStyle()?.media).toBe("all");
	});
});
