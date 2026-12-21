// @vitest-environment jsdom
import { createElement, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { it } from "vitest";

// React work scheduled outside act() keeps running in setImmediate slices. When a file
// ended with such work queued, Vitest tore down jsdom first and the next slice threw
// "window is not defined" as an unhandled error, failing the run (more often on Bun,
// whose slices land later). The unit setup drains React's scheduler before teardown.
it("lets React finish work it scheduled outside act() before jsdom is torn down", async () => {
	const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
	const actEnvironment = environment.IS_REACT_ACT_ENVIRONMENT;
	environment.IS_REACT_ACT_ENVIRONMENT = false;
	try {
		function Counter() {
			const [count, setCount] = useState(0);
			useEffect(() => {
				if (count < 50) setCount(count + 1);
			}, [count]);
			return createElement("p", null, String(count));
		}
		const container = document.createElement("div");
		document.body.append(container);
		createRoot(container).render(createElement(Counter));
		await new Promise((resolve) => setTimeout(resolve, 0));
	} finally {
		environment.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
	}
});
