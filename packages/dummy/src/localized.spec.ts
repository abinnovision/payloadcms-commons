import { describe, expect, it } from "vitest";

import { expandLocalized, localized } from "./localized.js";

const localization = { defaultLocale: "en", localeCodes: ["en", "de"] };

describe("expandLocalized", () => {
	it("builds the default locale as data and the others as overrides", () => {
		const data = localized((t) => ({
			slug: "/",
			title: t({ en: "Home", de: "Start" }),
		}));

		expect(expandLocalized("pages", data, localization)).toEqual({
			data: { slug: "/", title: "Home" },
			locales: { de: { slug: "/", title: "Start" } },
		});
	});

	it("falls back to the default locale's value", () => {
		const data = localized((t) => ({ title: t({ en: "Home" }) }));

		expect(expandLocalized("pages", data, localization).locales).toEqual({
			de: { title: "Home" },
		});
	});

	it("refuses a value missing both its locale and the default", () => {
		const data = localized((t) => ({ title: t({ fr: "Accueil" }) }));

		expect(() => expandLocalized("pages", data, localization)).toThrow(
			/none for the default locale "en"/,
		);
	});

	it("refuses localized data when localization is off", () => {
		const data = localized(() => ({ title: "x" }));

		expect(() => expandLocalized("pages", data, undefined)).toThrow(
			/needs localization enabled/,
		);
	});

	it("passes plain data through unchanged", () => {
		expect(expandLocalized("pages", { title: "Home" }, localization)).toEqual({
			data: { title: "Home" },
		});
	});
});
