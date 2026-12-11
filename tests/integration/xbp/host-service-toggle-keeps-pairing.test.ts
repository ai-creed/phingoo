// Turning the Phone Bridge off and on again keeps the paired phone, its
// identity and its stored keys; nothing is re-paired.
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeSodiumBackend, generateIdentity } from "@xavier/xbp/node";
import { sessionReportCapability } from "@ai-creed/command-contract";
import { XbpHostService } from "../../../services/xbp/xbp-host-service";
import { connectPeer, okStorage, pairPhone } from "./pairing-helpers";

let svc: XbpHostService | undefined;
afterEach(async () => {
	await svc?.stop();
	svc = undefined;
});

describe("XbpHostService.setEnabled (pairing across off and on)", () => {
	it("a phone paired before turning the bridge off is still paired after turning it on, with no new pairing", async () => {
		const backend = await createNodeSodiumBackend();
		const dir = mkdtempSync(join(tmpdir(), "xbp-toggle-pairing-"));
		const phone = generateIdentity(backend);
		const service = new XbpHostService({
			dir,
			secureStorage: okStorage,
			getSessionReport: async () => ({
				mode: "ready",
				focus: null,
				sessions: [],
			}),
			subscribeChanges: () => () => {},
		});
		svc = service;

		await service.setEnabled(true);
		const offer = await pairPhone(service, service.getStatus().port!, phone);

		const pairedPath = join(dir, "paired-device.enc");
		const identityPath = join(dir, "identity.enc");
		const pairedBefore = readFileSync(pairedPath);
		const identityBefore = readFileSync(identityPath);
		const { pairedAt } = service.getStatus();
		expect(pairedAt).not.toBeNull();

		await service.setEnabled(false);
		expect(service.getStatus()).toMatchObject({
			enabled: false,
			listening: false,
			residualListener: false,
			paired: true,
			pairedAt,
		});
		expect(readFileSync(pairedPath).equals(pairedBefore)).toBe(true);
		expect(readFileSync(identityPath).equals(identityBefore)).toBe(true);

		await service.setEnabled(true);
		const status = service.getStatus();
		expect(status).toMatchObject({
			enabled: true,
			listening: true,
			residualListener: false,
			paired: true,
			pairing: "idle",
			sas: null,
			pairedAt,
		});
		expect(readFileSync(pairedPath).equals(pairedBefore)).toBe(true);
		expect(readFileSync(identityPath).equals(identityBefore)).toBe(true);

		// The same phone, with no new pairing, completes an authenticated call
		// against the re-enabled bridge's new listener.
		const { peer, hostNode, transport } = await connectPeer(
			status.port!,
			phone,
			offer.signPubHex,
			offer.boxPubHex,
			{ requestTimeoutMs: 2000 },
		);
		try {
			await expect(
				peer.call(hostNode, sessionReportCapability, {}),
			).resolves.toMatchObject({ mode: "ready" });
		} finally {
			peer.stop();
			await transport.close();
		}
	});
});
