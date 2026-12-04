import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type * as GuardModule from "./consent-frame-guard.js";
import type { McpxConsentData } from "./consent-view.js";

/*
 * The real module pulls in the whole admin bundle, including SCSS. Only the
 * submit button matters here.
 */
vi.mock("@payloadcms/ui", () => ({
	Button: ({
		children,
		type,
		extraButtonProps,
	}: {
		children: React.ReactNode;
		type: string;
		extraButtonProps?: object;
	}) => (
		<button
			type={type === "submit" ? "submit" : "button"}
			{...extraButtonProps}
		>
			{children}
		</button>
	),
}));

vi.mock("@payloadcms/ui/elements/RenderServerComponent", () => ({
	RenderServerComponent: () => <span>logo</span>,
}));

vi.mock("@payloadcms/ui/shared", () => ({ PayloadLogo: () => null }));

// The guard renders nothing on the server; these tests look at what it guards.
vi.mock("./consent-frame-guard.js", () => ({
	McpxConsentFrameGuard: ({ children }: { children: React.ReactNode }) =>
		children,
}));

const { McpxConsentView } = await import("./consent-view.js");

const DATA: McpxConsentData = {
	clientName: "<script>alert(1)</script>",
	metadataHost: "client.example",
	redirectHost: "127.0.0.1:4000",
	loopback: true,
	presets: [
		{ name: "read", label: "Read" },
		{ name: "write", label: "Write" },
		{ name: "everything", label: "Everything" },
	],
};

const render = async (
	searchParams: Record<string, string>,
	data: McpxConsentData | null = DATA,
): Promise<string> =>
	renderToStaticMarkup(
		await McpxConsentView({
			loadConsent: () => Promise.resolve(data),
			decideUrl: "/api/mcpx/oauth/decide",
			initPageResult: { req: { headers: new Headers() } },
			payload: { config: { routes: { admin: "/admin" } } },
			searchParams,
		}),
	);

const forms = (html: string): string[] =>
	html.match(/<form[^>]*>[\s\S]*?<\/form>/g) ?? [];

describe("the McpxConsentView component", () => {
	it("shows the fixed unknown message for an unknown error", async () => {
		const html = await render({ error: "<b>injected</b>" });

		expect(html).toContain("could not be completed");
		expect(html).not.toContain("injected");
		expect(html).not.toContain("<form");
	});

	it("renders one form posting to the decide URL with allow and deny buttons", async () => {
		const html = await render({ consent: "sealed-consent" });
		const [form] = forms(html);

		expect(forms(html)).toHaveLength(1);
		expect(form).toContain('action="/api/mcpx/oauth/decide" method="post"');
		expect(form).toContain(
			'<input type="hidden" name="consent" value="sealed-consent"/>',
		);
		expect(form).toMatch(
			/<input type="radio" name="access" checked="" value="read"\/>/,
		);
		expect(form).toMatch(
			/value="write"\/><span>Write [^<]*<span[^>]*>[^<]*publish\./,
		);
		expect(form).not.toContain('value="custom"');
		expect(form).not.toContain('type="checkbox"');
		expect(form).toMatch(
			/<button type="submit" value="true" name="allow">Allow<\/button><button type="submit" value="false" name="allow">Deny<\/button>/,
		);
	});

	it("offers an app preset by its label", async () => {
		const html = await render(
			{ consent: "sealed-consent" },
			{ ...DATA, presets: [{ name: "tags-only", label: "Tags only" }] },
		);

		expect(html).toMatch(
			/value="tags-only"\/><span>Tags only <span[^>]*><\/span>/,
		);
	});

	it("renders the client name as text", async () => {
		const html = await render({ consent: "sealed-consent" });

		expect(html).not.toContain("<script>");
		expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
		expect(html).toContain("Published by client.example.");
		expect(html).toContain("runs on your computer");
		expect(html).not.toContain("127.0.0.1:4000");
	});

	it("names where a remote client's access goes and flags an unpublished one", async () => {
		const html = await render(
			{ consent: "sealed-consent" },
			{
				clientName: DATA.clientName,
				redirectHost: "client.example",
				loopback: false,
				presets: DATA.presets,
			},
		);

		expect(html).toContain("Unverified client. Access goes to client.example.");
		expect(html).toContain("Allow only clients you trust.");
	});

	it("offers a sign-in back to the consent without a consent it may show", async () => {
		for (const html of [
			await render({ consent: "sealed-consent" }, null),
			await render({ consent: "sealed-consent", error: "expired" }),
		]) {
			expect(html).not.toContain("<form");
			expect(html).toContain("expired");
			expect(html).toContain(
				`href="/admin/login?redirect=${encodeURIComponent(
					"/admin/mcp/authorize?consent=sealed-consent",
				)}"`,
			);
		}
	});
});

describe("the McpxConsentFrameGuard component", () => {
	it("renders nothing before its effect confirms the top-level window", async () => {
		const { McpxConsentFrameGuard } = await vi.importActual<typeof GuardModule>(
			"./consent-frame-guard.js",
		);

		expect(
			renderToStaticMarkup(
				<McpxConsentFrameGuard>
					<form />
				</McpxConsentFrameGuard>,
			),
		).toBe("");
	});
});
