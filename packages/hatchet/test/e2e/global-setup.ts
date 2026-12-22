import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { GenericContainer, Network, Wait } from "testcontainers";

import type { TestProject } from "vitest/node";

declare module "vitest" {
	export interface ProvidedContext {
		hatchet: { token: string; hostPort: string; apiUrl: string };
	}
}

// Keep in sync with apps/example-v4/compose.yaml.
const hatchetImage = "ghcr.io/hatchet-dev/hatchet/hatchet-lite:v0.110.5";

// The tenant hatchet-lite seeds on first start.
const tenantId = "707d0855-80ab-4e1f-a156-f1c4546cbf52";

/**
 * Starts Postgres and Hatchet Lite once for the e2e project.
 */
export default async function setup(project: TestProject) {
	const network = await new Network().start();
	const postgres = await new PostgreSqlContainer("postgres:15.6")
		.withNetwork(network)
		.withNetworkAliases("postgres")
		.withDatabase("hatchet")
		.withUsername("hatchet")
		.withPassword("hatchet")
		.start();
	const hatchet = await new GenericContainer(hatchetImage)
		.withNetwork(network)
		.withExposedPorts(7077, 8888, 8733)
		.withEnvironment({
			DATABASE_URL:
				"postgresql://hatchet:hatchet@postgres:5432/hatchet?sslmode=disable",
			SERVER_AUTH_COOKIE_DOMAIN: "localhost",
			SERVER_AUTH_COOKIE_INSECURE: "t",
			SERVER_GRPC_BIND_ADDRESS: "0.0.0.0",
			SERVER_GRPC_INSECURE: "t",
			SERVER_GRPC_BROADCAST_ADDRESS: "localhost:7077",
			SERVER_GRPC_PORT: "7077",
			SERVER_URL: "http://localhost:8888",
			SERVER_AUTH_SET_EMAIL_VERIFIED: "t",
			SERVER_INTERNAL_CLIENT_INTERNAL_GRPC_BROADCAST_ADDRESS: "localhost:7077",
		})
		.withWaitStrategy(Wait.forHttp("/ready", 8733))
		.withStartupTimeout(120_000)
		.start();

	const { exitCode, stdout, stderr } = await hatchet.exec([
		"/hatchet-admin",
		"token",
		"create",
		"--config",
		"/config",
		"--tenant-id",
		tenantId,
	]);

	if (exitCode !== 0) {
		throw new Error(`Failed to create a Hatchet token: ${stderr}`);
	}

	// The token was issued for the in-container addresses; the client overrides them.
	const host = hatchet.getHost();
	project.provide("hatchet", {
		token: stdout.trim(),
		hostPort: `${host}:${String(hatchet.getMappedPort(7077))}`,
		apiUrl: `http://${host}:${String(hatchet.getMappedPort(8888))}`,
	});

	return async () => {
		await hatchet.stop();
		await postgres.stop();
		await network.stop();
	};
}
