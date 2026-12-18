import { beforeAll, describe, expect, it } from "vitest";

import { focalPointWrite, uploadEditsRequest } from "./focal-point.js";
import { buildFixtureConfig } from "../../test/fixtures/config.js";

import type {
	PayloadRequest,
	SanitizedCollectionConfig,
	SanitizedConfig,
} from "payload";

describe("focalPointWrite", () => {
	let config: SanitizedConfig;

	const collection = (slug: string): SanitizedCollectionConfig => {
		const found = config.collections.find((entry) => entry.slug === slug);

		if (!found) {
			throw new Error(`No collection "${slug}".`);
		}

		return found;
	};

	beforeAll(async () => {
		config = await buildFixtureConfig();
	});

	it("drops an unchanged focal point from the data", () => {
		expect(
			focalPointWrite(
				collection("media"),
				{ focalX: 50, focalY: 50 },
				{ alt: "A", focalX: 50, focalY: 50 },
			),
		).toEqual({ data: { alt: "A" } });
	});

	it("moves a changed focal point out of the data", () => {
		expect(
			focalPointWrite(
				collection("media"),
				{ focalX: 50, focalY: 50 },
				{ alt: "A", focalX: 0, focalY: 50 },
			),
		).toEqual({ data: { alt: "A" }, focalPoint: { x: 0, y: 50 } });
	});

	it("refuses a coordinate outside 0 to 100", () => {
		expect(
			focalPointWrite(collection("media"), {}, { focalX: 101, focalY: -1 }),
		).toEqual({
			problems: [
				"/focalX: must be a number from 0 to 100",
				"/focalY: must be a number from 0 to 100",
			],
		});
	});

	it("leaves a collection without a focal point alone", () => {
		const data = { title: "T", focalX: 10 };

		expect(focalPointWrite(collection("pages"), {}, data)).toEqual({ data });
	});
});

describe("uploadEditsRequest", () => {
	const reqWith = (query: Record<string, unknown>) =>
		({ query }) as unknown as PayloadRequest;

	it("drops upload edits from the query and leaves the request alone", () => {
		const req = reqWith({ locale: "en", uploadEdits: { crop: { x: 1 } } });

		expect(uploadEditsRequest(req, undefined).query).toEqual({ locale: "en" });
		expect(req.query["uploadEdits"]).toEqual({ crop: { x: 1 } });
	});

	it("carries only the focal point as upload edits", () => {
		const req = reqWith({ uploadEdits: { crop: { x: 1 } } });

		expect(uploadEditsRequest(req, { x: 10, y: 20 }).query).toEqual({
			uploadEdits: { focalPoint: { x: 10, y: 20 } },
		});
	});
});
