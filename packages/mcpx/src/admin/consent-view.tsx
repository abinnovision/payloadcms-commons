import { Button } from "@payloadcms/ui";
import { RenderServerComponent } from "@payloadcms/ui/elements/RenderServerComponent";
import { PayloadLogo } from "@payloadcms/ui/shared";
import React from "react";

import { McpxConsentFrameGuard } from "./consent-frame-guard.js";
import { T } from "./tokens.js";

/**
 * What `loadConsent` returns for a pending authorization the signed-in admin
 * user may answer. `presets` lists the choices, built-in ones first.
 */
export interface McpxConsentData {
	clientName: string;
	metadataHost?: string;
	redirectHost: string;
	loopback: boolean;
	presets: { name: string; label: string }[];
}

interface McpxConsentViewProps {
	/**
	 * From the plugin, through `serverProps`.
	 */
	loadConsent: (
		headers: Headers,
		consent: string,
	) => Promise<McpxConsentData | null>;
	decideUrl: string;
	/**
	 * From Payload's custom view props.
	 */
	initPageResult: { req: { headers: Headers; i18n?: unknown; user?: unknown } };
	payload: {
		config: {
			routes: { admin: string };
			admin?: { components?: { graphics?: { Logo?: unknown } } };
		};
		importMap?: unknown;
	};
	searchParams?: Record<string, string | string[] | undefined>;
}

const MESSAGES = {
	expired:
		"This request expired or belongs to another account. Sign in with the account that started it, or connect again from your MCP client.",
	forbidden:
		"Your account cannot connect this MCP client. Ask an administrator for access.",
	unknown:
		"This request could not be completed. Connect again from your MCP client.",
};

// What the built-in presets do; app presets show their label alone.
const DESCRIPTIONS: Record<string, string> = {
	read: "Find and read content.",
	write: "Read, edit drafts and publish.",
	everything: "Write, plus delete and custom tools.",
};

const styles = {
	heading: { marginBottom: T.base },
	facts: { margin: `0 0 ${T.base}`, color: T.textSecondary },
	warning: {
		margin: `0 0 ${T.base}`,
		padding: `calc(${T.base} * 0.5) calc(${T.base} * 0.75)`,
		borderLeft: `3px solid ${T.danger}`,
		borderRadius: T.radius,
		color: T.text,
	},
	fieldset: {
		border: `1px solid ${T.border}`,
		borderRadius: T.radius,
		padding: `calc(${T.base} * 0.75)`,
		margin: `0 0 ${T.base}`,
	},
	option: {
		display: "flex",
		gap: `calc(${T.base} * 0.5)`,
		alignItems: "baseline",
		marginBottom: `calc(${T.base} * 0.5)`,
		color: T.text,
	},
	hint: { color: T.textTertiary },
	brand: { marginBottom: `calc(${T.base} * 2)` },
	buttons: { display: "flex", gap: `calc(${T.base} * 0.5)` },
} as const;

const Layout: React.FC<{
	logo: React.ReactNode;
	children: React.ReactNode;
}> = ({ logo, children }) => (
	<section className="template-minimal template-minimal--width-normal">
		<div className="template-minimal__wrap">
			<div style={styles.brand}>{logo}</div>
			{children}
		</div>
	</section>
);

const stringParam = (value: unknown): string | undefined =>
	typeof value === "string" ? value : undefined;

/**
 * The OAuth consent page at `<admin>/mcp/authorize`. The form posts natively,
 * so the browser sends the session cookie and `Sec-Fetch-Dest: document`.
 * Allow and Deny submit it with their own `allow` value.
 */
export const McpxConsentView = async ({
	loadConsent,
	decideUrl,
	initPageResult,
	payload,
	searchParams,
}: McpxConsentViewProps): Promise<React.ReactElement> => {
	// The login page's look: the configured admin logo above the content.
	const logo = RenderServerComponent({
		Component: payload.config.admin?.components?.graphics?.Logo as never,
		Fallback: PayloadLogo,
		importMap: payload.importMap as never,
		serverProps: {
			i18n: initPageResult.req.i18n,
			payload,
			searchParams,
			user: initPageResult.req.user,
		},
	});
	const consent = stringParam(searchParams?.["consent"]);
	const error = stringParam(searchParams?.["error"]);
	const data =
		error === undefined && consent !== undefined
			? await loadConsent(initPageResult.req.headers, consent)
			: null;

	if (!data || consent === undefined) {
		const admin = payload.config.routes.admin.replace(/\/$/, "");
		const page = `${admin}/mcp/authorize${consent === undefined ? "" : `?consent=${encodeURIComponent(consent)}`}`;
		const message =
			error === undefined || error === "expired"
				? MESSAGES.expired
				: error === "forbidden"
					? MESSAGES.forbidden
					: MESSAGES.unknown;

		return (
			<Layout logo={logo}>
				<h1 style={styles.heading}>Connect an MCP client</h1>
				<p>{message}</p>
				<a href={`${admin}/login?redirect=${encodeURIComponent(page)}`}>
					Sign in
				</a>
			</Layout>
		);
	}

	return (
		<Layout logo={logo}>
			<McpxConsentFrameGuard>
				<h1 style={styles.heading}>Connect {data.clientName}</h1>
				<p style={styles.facts}>
					{data.metadataHost === undefined
						? "Unverified client."
						: `Published by ${data.metadataHost}.`}
					{data.loopback ? null : ` Access goes to ${data.redirectHost}.`}
				</p>
				<p role="note" style={styles.warning}>
					{data.loopback
						? "This client runs on your computer. Allow it only if you just started it."
						: "Allow only clients you trust. They act as you, with the access you choose."}
				</p>
				<form action={decideUrl} method="post">
					<input name="consent" type="hidden" value={consent} />
					<fieldset style={styles.fieldset}>
						<legend>Access</legend>
						{data.presets.map((preset) => (
							<label key={preset.name} style={styles.option}>
								<input
									defaultChecked={preset.name === "read"}
									name="access"
									type="radio"
									value={preset.name}
								/>
								<span>
									{preset.label}{" "}
									<span style={styles.hint}>
										{Object.hasOwn(DESCRIPTIONS, preset.name)
											? DESCRIPTIONS[preset.name]
											: null}
									</span>
								</span>
							</label>
						))}
					</fieldset>
					{/* The first submit button is the form's default, so Enter allows. */}
					<div style={styles.buttons}>
						<Button
							buttonStyle="primary"
							extraButtonProps={{ name: "allow", value: "true" }}
							type="submit"
						>
							Allow
						</Button>
						<Button
							buttonStyle="secondary"
							extraButtonProps={{ name: "allow", value: "false" }}
							type="submit"
						>
							Deny
						</Button>
					</div>
				</form>
			</McpxConsentFrameGuard>
		</Layout>
	);
};
