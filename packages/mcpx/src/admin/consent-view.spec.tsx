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
	choices: { publish: true, delete: true, propose: false, apps: [] },
	scopes: ["read"],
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
			/<input type="radio" name="scope" checked="" value="read"\/><span>Read <span[^>]*>Read content and the schema\.<\/span>/,
		);
		expect(form).toMatch(
			/value="write"\/><span>Edit drafts <span[^>]*>Read, create/,
		);
		expect(form).toMatch(
			/type="radio" name="scope" value="publish"\/><span>Publish /,
		);
		expect(form).toMatch(
			/type="checkbox" name="scope" value="delete"\/><span>Delete /,
		);
		expect(form).toContain(
			"Clients act as you: these limits apply on top of what your account may do.",
		);
		expect(form).toMatch(
			/<button type="submit" value="true" name="allow">Allow<\/button><button type="submit" value="false" name="allow">Deny<\/button>/,
		);
	});

	it("checks the requested level and scopes", async () => {
		const html = await render(
			{ consent: "sealed-consent" },
			{ ...DATA, scopes: ["read", "write", "delete"] },
		);

		expect(html).toMatch(/type="radio" name="scope" checked="" value="write"/);
		expect(html).not.toMatch(/checked="" value="read"/);
		expect(html).toMatch(
			/type="checkbox" name="scope" checked="" value="delete"/,
		);
	});

	it("offers an app scope by its label", async () => {
		const html = await render(
			{ consent: "sealed-consent" },
			{
				...DATA,
				choices: {
					...DATA.choices,
					apps: [{ name: "reports", label: "Run site reports" }],
				},
			},
		);

		expect(html).toMatch(
			/type="checkbox" name="scope" value="reports"\/><span>Run site reports<\/span>/,
		);
	});

	it("hides publish and delete where nothing can use them", async () => {
		const html = await render(
			{ consent: "sealed-consent" },
			{
				...DATA,
				choices: { publish: false, delete: false, propose: false, apps: [] },
			},
		);

		expect(html).toContain('value="write"');
		expect(html).not.toContain('value="publish"');
		expect(html).not.toContain('value="delete"');
		expect(html).not.toContain('type="checkbox"');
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
				choices: DATA.choices,
				scopes: DATA.scopes,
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
