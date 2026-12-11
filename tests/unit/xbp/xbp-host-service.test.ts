// Real @xavier/xbp Peer crypto (used by the hasLivePhoneConnection() service-
// wiring tests below) signs/verifies via libsodium-wrappers, which throws
// under jsdom's realm ("unsupported input type for message" — a Uint8Array
// identity mismatch). This file needs the node environment, not the repo's
// jsdom unit default.
// @vitest-environment node
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	connectWebSocketClient,
	createNodeSodiumBackend,
	deriveHostId,
	fromHex,
	generateIdentity,
	Peer,
	ReferenceClient,
	toHex,
	type Transport,
} from "@xavier/xbp/node";
import {
	pauseSessionCapability,
	sessionReportCapability,
} from "@ai-creed/command-contract";
import {
	XbpHostService,
	isLiveConnection,
	PUSH_WAKE_CONNECTED_WINDOW_MS,
} from "../../../services/xbp/xbp-host-service";
import { createLanWebSocketHost } from "../../../services/xbp/lan-websocket-transport";
import { NEW_PAIRING_GRANTS } from "../../../services/xbp/xbp-grants";
import type { XbpActingExecutor } from "../../../services/xbp/xbp-acting-executor";
import type { XbpPtyInputExecutor } from "../../../services/xbp/xbp-pty-input-executor";
import type { PushTokenHandlers } from "../../../services/xbp/xbp-push-token-handlers";
import type { PtyInspectBinding } from "../../../services/xbp/xbp-peer-session";
import { XbpSecureStorageUnavailableError } from "../../../services/xbp/xbp-identity-store";
import { XbpAuditSink } from "../../../services/xbp/xbp-audit-sink";
import { XbpPairedDeviceStore } from "../../../services/xbp/xbp-paired-device-store";
import { XbpPushTokenStore } from "../../../services/xbp/xbp-push-token-store";
import type { RelayControlSocket } from "../../../services/xbp/relay-registration";
import type { AttachableSocket } from "../../../services/xbp/attachable-transport";

// Pin auto-detect: the real tailscaleIPv4() reads this machine's interfaces,
// so a developer box with Tailscale up would grow a second offer candidate in
// every LAN-only assertion. Default null = no Tailscale; tests opt in.
const netState = vi.hoisted(() => ({ tailscaleIPv4: null as string | null }));
// The LAN host stays real (a live WebSocket server), wrapped so a test can make
// its close() reject, spy on its sends, and push a frame straight into every
// handler currently registered through its transport.onFrame.
const lanState = vi.hoisted(() => ({
	closeError: null as Error | null,
	frameHandlers: new Set<(frame: Uint8Array) => void>(),
	realCloses: [] as Array<() => Promise<void>>,
}));
const lanSend = vi.hoisted(() => vi.fn());
const lanClose = vi.hoisted(() => vi.fn());
vi.mock("../../../services/xbp/lan-websocket-transport", async (original) => {
	const actual =
		await original<
			typeof import("../../../services/xbp/lan-websocket-transport")
		>();
	return {
		...actual,
		tailscaleIPv4: () => netState.tailscaleIPv4,
		createLanWebSocketHost: vi.fn(
			async (opts?: Parameters<typeof actual.createLanWebSocketHost>[0]) => {
				const host = await actual.createLanWebSocketHost(opts);
				lanState.realCloses.push(host.close);
				return {
					...host,
					transport: {
						...host.transport,
						send: async (frame: Uint8Array) => {
							lanSend(frame);
							await host.transport.send(frame);
						},
						onFrame: (handler: (frame: Uint8Array) => void) => {
							lanState.frameHandlers.add(handler);
							const off = host.transport.onFrame(handler);
							return () => {
								lanState.frameHandlers.delete(handler);
								off();
							};
						},
					},
					close: async () => {
						lanClose();
						if (lanState.closeError) throw lanState.closeError;
						await host.close();
					},
				};
			},
		),
	};
});

function deliverFrame(frame: Uint8Array): void {
	for (const handler of [...lanState.frameHandlers]) handler(frame);
}

const okStorage = {
	isEncryptionAvailable: () => true,
	encryptString: (s: string) => Buffer.from(s, "utf8"),
	decryptString: (b: Buffer) => b.toString("utf8"),
};

function makeService(
	opts: {
		storage?: typeof okStorage;
		dir?: string;
		initialRelayBaseUrl?: string;
		initialReachHost?: string;
		relaySocketFactory?: (url: string) => RelayControlSocket;
		relayJitter?: () => number;
		relayAcceptDial?: (
			url: string,
			attach: (socket: AttachableSocket) => void,
		) => void;
		onStatusChange?: () => void;
		now?: () => number;
	} = {},
) {
	const {
		storage = okStorage,
		dir = mkdtempSync(join(tmpdir(), "xbp-svc-")),
		...rest
	} = opts;
	return new XbpHostService({
		dir,
		secureStorage: storage,
		getSessionReport: async () => ({
			mode: "ready",
			focus: null,
			sessions: [],
		}),
		subscribeChanges: () => () => {},
		...rest,
	});
}

// Schema-valid hex fixtures: RelayHostBound (vendor protocol/relay.ts) pins
// hostIdHex/nonceHex at 64 hex chars and tokenHex at 32 — the machine parses
// every relay frame, so short/non-hex placeholders would fail PARSE and close
// 4400 before reaching the service. See relay-registration.test.ts for the
// same adaptation.
const HOST_ID_HEX = "ab".repeat(32); // 64 hex chars
const NONCE_HEX = "00".repeat(32); // 64 hex chars
const TOKEN_HEX = "cd".repeat(16); // 32 hex chars

// A scripted relay control socket the service dials through relaySocketFactory,
// letting the test drive the relay's open/message/close events with no network.
// Mirrors the ws close semantics (a local close() also fires the close event).
function relayHarness() {
	const dialed: string[] = [];
	const closedWith: number[] = [];
	let sock: {
		open: () => void;
		message: (m: unknown) => void;
		closeFromRelay: (code: number) => void;
	} | null = null;

	const factory = (url: string): RelayControlSocket => {
		dialed.push(url);
		let onOpen: (() => void) | null = null;
		let onMessage: ((d: unknown) => void) | null = null;
		let onClose: ((c: number) => void) | null = null;
		const s: RelayControlSocket = {
			send: () => {},
			close: (code) => {
				closedWith.push(code ?? 1000);
				onClose?.(code ?? 1000);
			},
			onOpen: (cb) => {
				onOpen = cb;
			},
			onMessage: (cb) => {
				onMessage = cb;
			},
			onClose: (cb) => {
				onClose = cb;
			},
		};
		sock = {
			open: () => onOpen?.(),
			message: (m) => onMessage?.(JSON.stringify(m)),
			closeFromRelay: (c) => onClose?.(c),
		};
		return s;
	};

	// Drive the full happy-path handshake to "registered".
	const register = () => {
		sock!.open();
		sock!.message({ t: "challenge", nonceHex: NONCE_HEX });
		sock!.message({ t: "registered", hostId: HOST_ID_HEX });
	};

	// A no-op attachable socket the accept-dial seam can hand to lan.attach().
	const attachableStub = (): AttachableSocket => ({
		send: () => {},
		close: () => {},
		onMessage: () => {},
		onClose: () => {},
	});

	return {
		factory,
		dialed,
		closedWith,
		register,
		attachableStub,
		sock: () => sock!,
	};
}

let svc: XbpHostService | undefined;
afterEach(async () => {
	lanState.closeError = null;
	await svc?.stop();
	svc = undefined;
	netState.tailscaleIPv4 = null;
	// Close every real server, including one a test left as a leftover.
	for (const close of lanState.realCloses.splice(0)) await close();
	lanState.frameHandlers.clear();
	lanSend.mockClear();
	lanClose.mockClear();
	vi.mocked(createLanWebSocketHost).mockClear();
});

describe("XbpHostService", () => {
	it("starts a LAN listener and reports status", async () => {
		svc = makeService();
		const res = await svc.start();
		expect(res.listening).toBe(true);
		expect(res.port).toBeGreaterThan(0);
		expect(svc.getStatus()).toMatchObject({
			enabled: true,
			listening: true,
			residualListener: false,
		});
	});

	it("fails closed when secure storage is unavailable", async () => {
		const dir = mkdtempSync(join(tmpdir(), "xbp-svc-"));
		svc = new XbpHostService({
			dir,
			secureStorage: { ...okStorage, isEncryptionAvailable: () => false },
			getSessionReport: async () => ({
				mode: "ready",
				focus: null,
				sessions: [],
			}),
			subscribeChanges: () => () => {},
		});
		await expect(svc.start()).rejects.toBeInstanceOf(
			XbpSecureStorageUnavailableError,
		);
		expect(svc.getStatus().listening).toBe(false);
		// AC6: the safeStorage-unavailable refusal must be written to the audit log.
		const audit = new XbpAuditSink({ dir });
		expect(audit.entries()).toContainEqual(
			expect.objectContaining({
				outcome: "rejected",
				reason: "safe-storage-unavailable",
			}),
		);
	});

	it("disable (setEnabled false) stops listening and drops the session", async () => {
		svc = makeService();
		await svc.start();
		await svc.setEnabled(false);
		expect(svc.getStatus().listening).toBe(false);
	});

	it("setKillSwitch(true) leaves the bridge listening and forwards to the pairing host", async () => {
		svc = makeService();
		await svc.start();
		svc.setKillSwitch(true);
		expect(svc.getStatus().listening).toBe(true);
		// pairing host refuses sealed frames under kill: exercised end-to-end in
		// tests/integration/xbp/kill-switch.test.ts; here we assert no teardown.
		svc.setKillSwitch(false);
		expect(svc.getStatus().listening).toBe(true);
	});

	it("reports sas:null before any pair-request arrives", async () => {
		svc = makeService();
		await svc.start();
		expect(svc.getStatus().sas).toBeNull();
	});

	it("re-attaches a persisted paired device on restart (paired survives a fresh start)", async () => {
		const backend = await createNodeSodiumBackend();
		const dir = mkdtempSync(join(tmpdir(), "xbp-restart-"));
		const phone = generateIdentity(backend);
		new XbpPairedDeviceStore({ dir, secureStorage: okStorage }).save({
			signPubHex: toHex(phone.sign.publicKey),
			boxPubHex: toHex(phone.box.publicKey),
			pairedAt: 1,
		});
		svc = new XbpHostService({
			dir,
			secureStorage: okStorage,
			getSessionReport: async () => ({
				mode: "ready",
				focus: null,
				sessions: [],
			}),
			subscribeChanges: () => () => {},
		});
		await svc.start();
		expect(svc.getStatus().paired).toBe(true);
	});

	it("forgetDevice() clears the paired device, push token, audits once, emits status, and stays enabled", async () => {
		const backend = await createNodeSodiumBackend();
		const dir = mkdtempSync(join(tmpdir(), "xbp-forget-"));
		const phone = generateIdentity(backend);
		new XbpPairedDeviceStore({ dir, secureStorage: okStorage }).save({
			signPubHex: toHex(phone.sign.publicKey),
			boxPubHex: toHex(phone.box.publicKey),
			pairedAt: 1,
		});
		const pushTokenStore = new XbpPushTokenStore({
			dir,
			secureStorage: okStorage,
		});
		pushTokenStore.save({
			expoPushToken: "ExponentPushToken[forget-me]",
			platform: "ios",
			registeredAt: 1,
		});
		let statusChanges = 0;
		svc = new XbpHostService({
			dir,
			secureStorage: okStorage,
			getSessionReport: async () => ({
				mode: "ready",
				focus: null,
				sessions: [],
			}),
			subscribeChanges: () => () => {},
			onStatusChange: () => {
				statusChanges++;
			},
			pushTokenStore,
		});
		await svc.start();
		expect(svc.getStatus().paired).toBe(true);
		expect(pushTokenStore.exists()).toBe(true);
		const changesBefore = statusChanges;

		await svc.forgetDevice();

		const status = svc.getStatus();
		expect(status.paired).toBe(false);
		expect(status.enabled).toBe(true);
		expect(status.listening).toBe(true);
		expect(status.sas).toBeNull();
		expect(
			new XbpPairedDeviceStore({ dir, secureStorage: okStorage }).load(),
		).toBeNull();
		expect(pushTokenStore.exists()).toBe(false);
		expect(statusChanges).toBe(changesBefore + 1);

		// Exactly one accepted device-forgotten entry, zero rejected noise.
		const entries = new XbpAuditSink({ dir }).entries();
		expect(
			entries.filter(
				(e) => e.outcome === "accepted" && e.reason === "device-forgotten",
			),
		).toHaveLength(1);
		expect(entries.filter((e) => e.outcome === "rejected")).toHaveLength(0);
	});

	it("forgetDevice() is idempotent when nothing is paired", async () => {
		svc = makeService();
		await svc.start();
		await svc.forgetDevice();
		await svc.forgetDevice();
		expect(svc.getStatus().paired).toBe(false);
		expect(svc.getStatus().enabled).toBe(true);
		expect(svc.getStatus().listening).toBe(true);
	});

	it("offer carries only the LAN URL when relayBaseUrl is unset", async () => {
		svc = makeService();
		await svc.start();
		const offer = await svc.startPairing();
		expect(offer.connect.urls).toHaveLength(1);
		expect(offer.connect.urls[0]).toMatch(/^ws:\/\//);
	});

	it("offer carries LAN first, relay /connect/<hostId> second when set", async () => {
		svc = makeService({ initialRelayBaseUrl: "wss://relay.example.com" });
		await svc.start();
		const offer = await svc.startPairing();
		expect(offer.connect.urls).toHaveLength(2);
		expect(offer.connect.urls[0]).toMatch(/^ws:\/\//);
		const backend = await createNodeSodiumBackend();
		const expectedHostId = deriveHostId(backend, fromHex(offer.signPubHex));
		expect(offer.connect.urls[1]).toBe(
			`wss://relay.example.com/connect/${expectedHostId}`,
		);
	});

	it("offer appends ws://<reachHost>:<port> after LAN when initialReachHost is set", async () => {
		svc = makeService({ initialReachHost: "myhost.tailnet.ts.net" });
		const { addr, port } = await svc.start();
		const offer = await svc.startPairing();
		expect(offer.connect.urls).toEqual([
			`ws://${addr ?? "127.0.0.1"}:${port}`,
			`ws://myhost.tailnet.ts.net:${port}`,
		]);
	});

	it("empty initialReachHost keeps the single-LAN offer unchanged", async () => {
		svc = makeService({ initialReachHost: "" });
		const { addr, port } = await svc.start();
		const offer = await svc.startPairing();
		expect(offer.connect.urls).toEqual([`ws://${addr ?? "127.0.0.1"}:${port}`]);
	});

	it("whitespace-only initialReachHost is treated as unset", async () => {
		svc = makeService({ initialReachHost: "   " });
		const { addr, port } = await svc.start();
		const offer = await svc.startPairing();
		expect(offer.connect.urls).toEqual([`ws://${addr ?? "127.0.0.1"}:${port}`]);
	});

	it("offer auto-detects the Tailscale IPv4 as reach when reachHost is unset", async () => {
		netState.tailscaleIPv4 = "100.110.83.27";
		svc = makeService();
		const { addr, port } = await svc.start();
		const offer = await svc.startPairing();
		expect(offer.connect.urls).toEqual([
			`ws://${addr ?? "127.0.0.1"}:${port}`,
			`ws://100.110.83.27:${port}`,
		]);
	});

	it("explicit initialReachHost wins over the auto-detected Tailscale IPv4", async () => {
		netState.tailscaleIPv4 = "100.110.83.27";
		svc = makeService({ initialReachHost: "myhost.tailnet.ts.net" });
		const { addr, port } = await svc.start();
		const offer = await svc.startPairing();
		expect(offer.connect.urls).toEqual([
			`ws://${addr ?? "127.0.0.1"}:${port}`,
			`ws://myhost.tailnet.ts.net:${port}`,
		]);
	});

	it("offer stays LAN-only when reachHost is unset and no Tailscale interface exists", async () => {
		netState.tailscaleIPv4 = null;
		svc = makeService();
		const { addr, port } = await svc.start();
		const offer = await svc.startPairing();
		expect(offer.connect.urls).toEqual([`ws://${addr ?? "127.0.0.1"}:${port}`]);
	});

	it("offer orders [LAN, reach, relay/connect/<hostId>] when reach and relay are both set", async () => {
		svc = makeService({
			initialReachHost: "myhost.tailnet.ts.net",
			initialRelayBaseUrl: "wss://relay.example.com",
		});
		const { addr, port } = await svc.start();
		const offer = await svc.startPairing();
		const backend = await createNodeSodiumBackend();
		const expectedHostId = deriveHostId(backend, fromHex(offer.signPubHex));
		expect(offer.connect.urls).toEqual([
			`ws://${addr ?? "127.0.0.1"}:${port}`,
			`ws://myhost.tailnet.ts.net:${port}`,
			`wss://relay.example.com/connect/${expectedHostId}`,
		]);
	});
});

describe("XbpHostService relay registration lifecycle", () => {
	const BASE = "wss://relay.example.com";

	it("start() with initialRelayBaseUrl dials <base>/host and registers", async () => {
		const dir = mkdtempSync(join(tmpdir(), "xbp-relay-"));
		const h = relayHarness();
		svc = makeService({
			dir,
			initialRelayBaseUrl: BASE,
			relaySocketFactory: h.factory,
			relayJitter: () => 1,
		});
		await svc.start();
		expect(h.dialed).toEqual([`${BASE}/host`]);
		expect(svc.getStatus().relay).toBe("retrying"); // dialed (connecting), not yet registered

		h.register();
		expect(svc.getStatus().relay).toBe("registered");

		expect(new XbpAuditSink({ dir }).entries()).toContainEqual(
			expect.objectContaining({
				event: "relay-registered",
				level: "info",
				outcome: "accepted",
				cap: null,
			}),
		);
	});

	it("start() without a relayBaseUrl performs zero relay dials and relay is off", async () => {
		const h = relayHarness();
		svc = makeService({ relaySocketFactory: h.factory });
		await svc.start();
		expect(h.dialed).toEqual([]);
		expect(svc.getStatus().relay).toBe("off");
	});

	it("relay close after registration flips relay to retrying and audits the loss", async () => {
		const dir = mkdtempSync(join(tmpdir(), "xbp-relay-"));
		const h = relayHarness();
		svc = makeService({
			dir,
			initialRelayBaseUrl: BASE,
			relaySocketFactory: h.factory,
			relayJitter: () => 1,
		});
		await svc.start();
		h.register();
		expect(svc.getStatus().relay).toBe("registered");

		h.sock().closeFromRelay(1006);
		expect(svc.getStatus().relay).toBe("retrying");

		expect(new XbpAuditSink({ dir }).entries()).toContainEqual(
			expect.objectContaining({
				event: "relay-registration-lost",
				level: "info",
			}),
		);
	});

	it("incoming-session dials the accept URL once and audits when the socket lands", async () => {
		const dir = mkdtempSync(join(tmpdir(), "xbp-relay-"));
		const h = relayHarness();
		const acceptDials: {
			url: string;
			attach: (socket: AttachableSocket) => void;
		}[] = [];
		svc = makeService({
			dir,
			initialRelayBaseUrl: BASE,
			relaySocketFactory: h.factory,
			relayJitter: () => 1,
			relayAcceptDial: (url, attach) => acceptDials.push({ url, attach }),
		});
		await svc.start();
		h.register();

		h.sock().message({ t: "incoming-session", token: TOKEN_HEX });
		expect(acceptDials).toHaveLength(1);
		expect(acceptDials[0].url).toBe(`${BASE}/accept/${TOKEN_HEX}`);

		// No audit until the accept socket actually opens (attach callback fires).
		expect(
			new XbpAuditSink({ dir })
				.entries()
				.some((e) => e.event === "relay-session-accepted"),
		).toBe(false);

		acceptDials[0].attach(h.attachableStub());
		expect(new XbpAuditSink({ dir }).entries()).toContainEqual(
			expect.objectContaining({
				event: "relay-session-accepted",
				level: "info",
			}),
		);
	});

	it("applyRelayBaseUrl: no-op on same value, teardown on '', restart on change, emits status", async () => {
		const h = relayHarness();
		let statusChanges = 0;
		svc = makeService({
			initialRelayBaseUrl: BASE,
			relaySocketFactory: h.factory,
			relayJitter: () => 1,
			onStatusChange: () => {
				statusChanges++;
			},
		});
		await svc.start();
		h.register();
		expect(svc.getStatus().relay).toBe("registered");

		// Same value: no teardown, no extra dial, no status emit.
		const dialsBefore = h.dialed.length;
		const changesBeforeNoop = statusChanges;
		svc.applyRelayBaseUrl(BASE);
		expect(h.dialed).toHaveLength(dialsBefore);
		expect(statusChanges).toBe(changesBeforeNoop);
		expect(svc.getStatus().relay).toBe("registered");

		// Empty string tears down.
		const changesBeforeTeardown = statusChanges;
		svc.applyRelayBaseUrl("");
		expect(svc.getStatus().relay).toBe("off");
		expect(statusChanges).toBeGreaterThan(changesBeforeTeardown);

		// New base restarts registration against the new host.
		svc.applyRelayBaseUrl("wss://other.example");
		expect(h.dialed.at(-1)).toBe("wss://other.example/host");
		expect(svc.getStatus().relay).toBe("retrying"); // connecting maps to retrying
	});

	it("stop() tears down relay registration and closes the control channel", async () => {
		const h = relayHarness();
		svc = makeService({
			initialRelayBaseUrl: BASE,
			relaySocketFactory: h.factory,
			relayJitter: () => 1,
		});
		await svc.start();
		h.register();
		expect(svc.getStatus().relay).toBe("registered");

		await svc.stop();
		expect(svc.getStatus().relay).toBe("off");
		expect(h.closedWith.length).toBeGreaterThan(0);
		svc = undefined; // already stopped; skip afterEach double-stop
	});

	it("setKillSwitch(true) does NOT tear down relay registration", async () => {
		const h = relayHarness();
		svc = makeService({
			initialRelayBaseUrl: BASE,
			relaySocketFactory: h.factory,
			relayJitter: () => 1,
		});
		await svc.start();
		h.register();
		expect(svc.getStatus().relay).toBe("registered");

		svc.setKillSwitch(true);
		expect(svc.getStatus().relay).toBe("registered");
	});

	it("applyRelayBaseUrl while disabled is inert (zero dials, relay off); a later start() picks up the stored base", async () => {
		const h = relayHarness();
		svc = makeService({ relaySocketFactory: h.factory });
		// start() was never called: the bridge is disabled.
		expect(() => svc!.applyRelayBaseUrl(BASE)).not.toThrow();
		expect(h.dialed).toEqual([]);
		expect(svc.getStatus().relay).toBe("off");

		// The base is stored regardless: start() dials it once the bridge comes up.
		await svc.start();
		expect(h.dialed).toEqual([`${BASE}/host`]);
	});

	it("applyRelayBaseUrl after a failed setEnabled(true) does not throw and leaves relay off", async () => {
		const h = relayHarness();
		const dir = mkdtempSync(join(tmpdir(), "xbp-svc-"));
		svc = new XbpHostService({
			dir,
			// Fails-closed inside start(): identity/backend never get set, but
			// setEnabled(true) already flipped `enabled` before awaiting start().
			secureStorage: { ...okStorage, isEncryptionAvailable: () => false },
			getSessionReport: async () => ({
				mode: "ready",
				focus: null,
				sessions: [],
			}),
			subscribeChanges: () => () => {},
			relaySocketFactory: h.factory,
		});
		await expect(svc.setEnabled(true)).rejects.toThrow();

		expect(() => svc!.applyRelayBaseUrl(BASE)).not.toThrow();
		expect(h.dialed).toEqual([]);
		expect(svc.getStatus().relay).toBe("off");
	});
});

describe("isLiveConnection (push-wake suppress signal)", () => {
	const at = 100_000;
	it("false with no stamp", () => {
		expect(isLiveConnection(null, () => true, at)).toBe(false);
	});
	it("true while the stamped socket is open inside the window", () => {
		expect(
			isLiveConnection({ generation: 7, at }, (g) => g === 7, at + 10_000),
		).toBe(true);
	});
	it("releases the moment the stamped socket closes, other sockets notwithstanding", () => {
		// isSocketLive(7) false even though OTHER generations (a scanner) are live
		expect(
			isLiveConnection({ generation: 7, at }, (g) => g === 9, at + 1_000),
		).toBe(false);
	});
	it("a scanner socket opened after disconnect can never sustain suppression", () => {
		// stamp bound to closed gen 7; live gen 8 is unauthenticated
		expect(
			isLiveConnection({ generation: 7, at }, (g) => g === 8, at + 5_000),
		).toBe(false);
	});
	it("recency lapse releases while the socket stays open", () => {
		expect(
			isLiveConnection(
				{ generation: 7, at },
				() => true,
				at + PUSH_WAKE_CONNECTED_WINDOW_MS + 1,
			),
		).toBe(false);
	});
	it("boundary: exactly the window is still live", () => {
		expect(
			isLiveConnection(
				{ generation: 7, at },
				() => true,
				at + PUSH_WAKE_CONNECTED_WINDOW_MS,
			),
		).toBe(true);
	});
});

// Class-seam coverage for Task 4's consumed signal: isLiveConnection above is
// exercised as a pure predicate only, so hasLivePhoneConnection() itself
// (the wiring at start() binding getInboundGeneration to the real LAN
// transport) had zero coverage. These tests drive a real paired phone over
// the real WebSocket LAN listener so the killGuard stamp and the transport's
// generation bookkeeping are proven together, the way Task 4's watcher will
// actually observe them.
async function connectAuthedPhone(
	svc: XbpHostService,
	port: number,
	phone: ReturnType<typeof generateIdentity>,
) {
	const backend = await createNodeSodiumBackend();
	const offer = await svc.startPairing(); // only to learn the host's public keys
	const transport = await connectWebSocketClient(`ws://127.0.0.1:${port}`);
	const client = new Peer({ backend, identity: phone, transport });
	const hostNode = client.addPeer(
		fromHex(offer.signPubHex),
		fromHex(offer.boxPubHex),
		[],
	);
	client.start();
	return { client, hostNode, transport };
}

describe("hasLivePhoneConnection (push-wake v2 §3 gate 2 — service-level wiring)", () => {
	it("is false before any call, true right after a real authenticated call, and false again once the recency window lapses while the socket stays open", async () => {
		const backend = await createNodeSodiumBackend();
		const dir = mkdtempSync(join(tmpdir(), "xbp-livephone-"));
		const phone = generateIdentity(backend);
		new XbpPairedDeviceStore({ dir, secureStorage: okStorage }).save({
			signPubHex: toHex(phone.sign.publicKey),
			boxPubHex: toHex(phone.box.publicKey),
			pairedAt: 1,
		});
		let currentTime = 1_700_000_000_000;
		svc = makeService({ dir, now: () => currentTime });
		const { port } = await svc.start();
		expect(svc.hasLivePhoneConnection()).toBe(false); // nothing has called in yet

		const { client, hostNode, transport } = await connectAuthedPhone(
			svc,
			port!,
			phone,
		);
		await expect(
			client.call(hostNode, sessionReportCapability, {}),
		).resolves.toMatchObject({ mode: "ready" });

		expect(svc.hasLivePhoneConnection()).toBe(true);

		// Recency lapse: the socket is still open, only the clock moved.
		currentTime += PUSH_WAKE_CONNECTED_WINDOW_MS + 1;
		expect(svc.hasLivePhoneConnection()).toBe(false);

		client.stop();
		await transport.close();
	});

	it("flips false the moment the stamped socket closes, even inside the recency window", async () => {
		const dir = mkdtempSync(join(tmpdir(), "xbp-livephone-close-"));
		const backend = await createNodeSodiumBackend();
		const phone = generateIdentity(backend);
		new XbpPairedDeviceStore({ dir, secureStorage: okStorage }).save({
			signPubHex: toHex(phone.sign.publicKey),
			boxPubHex: toHex(phone.box.publicKey),
			pairedAt: 1,
		});
		svc = makeService({ dir });
		const { port } = await svc.start();

		const { client, hostNode, transport } = await connectAuthedPhone(
			svc,
			port!,
			phone,
		);
		await expect(
			client.call(hostNode, sessionReportCapability, {}),
		).resolves.toMatchObject({ mode: "ready" });
		expect(svc.hasLivePhoneConnection()).toBe(true);

		client.stop();
		await transport.close(); // closes the real socket the stamp is bound to

		// The server-side close event lands asynchronously; poll rather than
		// assume it has already been processed by the time close() resolves.
		await vi.waitFor(() => {
			expect(svc!.hasLivePhoneConnection()).toBe(false);
		});
	});
});

describe("XbpHostService stop failure", () => {
	const refused = { ok: false as const, code: "no-live-agent" as const };
	let unhandledRejections: unknown[] = [];
	const collectRejection = (reason: unknown) => {
		unhandledRejections.push(reason);
	};
	const onStatusChange = vi.fn();
	const acting = {
		pause: vi.fn(async () => refused),
		resume: vi.fn(async () => refused),
		stop: vi.fn(async () => refused),
	} satisfies XbpActingExecutor;
	const ptyInput = {
		handle: vi.fn(),
	} satisfies XbpPtyInputExecutor;
	const pushTokenHandlers = {
		register: vi.fn(),
		deregister: vi.fn(),
	} satisfies PushTokenHandlers;
	// registry and catalog stub only the methods the peer session reaches.
	const ptyRegistry = {
		subscribe: vi.fn(),
		unsubscribe: vi.fn(),
		pullRows: vi.fn(),
		setWatchViewport: vi.fn(),
	};
	const ptyCatalog = { listPtys: vi.fn() };
	const ptyInspectMethods = {
		bindHintEmitter: vi.fn(),
		onPeerDetach: vi.fn(),
		onRePair: vi.fn(),
		isKnownWorktree: vi.fn(async () => false),
		auditRefusal: vi.fn(),
	};
	const ptyInspect: PtyInspectBinding = {
		...ptyInspectMethods,
		registry: ptyRegistry as unknown as PtyInspectBinding["registry"],
		catalog: ptyCatalog as unknown as PtyInspectBinding["catalog"],
	};
	const sideEffectSpies = [
		lanSend,
		onStatusChange,
		...Object.values(acting),
		...Object.values(ptyInput),
		...Object.values(pushTokenHandlers),
		...Object.values(ptyRegistry),
		...Object.values(ptyCatalog),
		...Object.values(ptyInspectMethods),
	];
	let pairRequestFrame: Uint8Array;
	let pairedPeerFrame: Uint8Array;

	beforeEach(() => {
		unhandledRejections = [];
		process.on("unhandledRejection", collectRejection);
		for (const spy of sideEffectSpies) spy.mockClear();
	});
	afterEach(() => {
		process.off("unhandledRejection", collectRejection);
	});

	// A frame sealed by the paired phone, captured instead of sent, so the test
	// can deliver it to whatever is still subscribed to the host transport.
	function sealPauseCall(
		backend: Awaited<ReturnType<typeof createNodeSodiumBackend>>,
		phone: ReturnType<typeof generateIdentity>,
		hostSignPubHex: string,
		hostBoxPubHex: string,
	): Uint8Array {
		const sent: Uint8Array[] = [];
		const capture: Transport = {
			send: async (frame) => {
				sent.push(frame);
			},
			onFrame: () => () => {},
			close: async () => {},
		};
		const client = new Peer({ backend, identity: phone, transport: capture });
		const hostNode = client.addPeer(
			fromHex(hostSignPubHex),
			fromHex(hostBoxPubHex),
			[],
		);
		client
			.call(hostNode, pauseSessionCapability, { worktreeId: "wt-1" })
			.catch(() => {});
		client.stop();
		expect(sent).toHaveLength(1);
		return sent[0];
	}

	async function startPairedService(): Promise<XbpHostService> {
		const backend = await createNodeSodiumBackend();
		const dir = mkdtempSync(join(tmpdir(), "xbp-stop-failure-"));
		const phone = generateIdentity(backend);
		new XbpPairedDeviceStore({ dir, secureStorage: okStorage }).save({
			signPubHex: toHex(phone.sign.publicKey),
			boxPubHex: toHex(phone.box.publicKey),
			pairedAt: 1,
			grantedPermissions: [...NEW_PAIRING_GRANTS],
		});
		const service = new XbpHostService({
			dir,
			secureStorage: okStorage,
			getSessionReport: async () => ({
				mode: "ready",
				focus: null,
				sessions: [],
			}),
			subscribeChanges: () => () => {},
			onStatusChange,
			acting,
			ptyInput,
			ptyInspect,
			pushTokenHandlers,
		});
		await service.setEnabled(true);
		const offer = await service.startPairing();
		pairRequestFrame = new ReferenceClient({
			backend,
			identity: generateIdentity(backend),
		}).buildPairRequest(offer.token);
		pairedPeerFrame = sealPauseCall(
			backend,
			phone,
			offer.signPubHex,
			offer.boxPubHex,
		);
		return service;
	}

	async function failStop(service: XbpHostService): Promise<void> {
		lanState.closeError = new Error("EBUSY");
		await expect(service.setEnabled(false)).rejects.toThrow("EBUSY");
	}

	async function flushMicrotasksAndTimers(): Promise<void> {
		for (let i = 0; i < 5; i++) {
			await new Promise((resolve) => setImmediate(resolve));
		}
		await new Promise((resolve) => setTimeout(resolve, 20));
	}

	async function expectLeftoverListenerInert(service: XbpHostService) {
		const statusCalls = onStatusChange.mock.calls.length;
		const statusBefore = service.getStatus();
		for (const frame of [pairRequestFrame, pairedPeerFrame]) {
			expect(() => deliverFrame(frame)).not.toThrow();
		}
		await flushMicrotasksAndTimers();
		expect(unhandledRejections).toEqual([]);
		expect(lanSend).not.toHaveBeenCalled();
		for (const spy of [
			...Object.values(acting),
			...Object.values(ptyInput),
			...Object.values(pushTokenHandlers),
			...Object.values(ptyRegistry),
			...Object.values(ptyCatalog),
			...Object.values(ptyInspectMethods),
		]) {
			expect(spy).not.toHaveBeenCalled();
		}
		expect(onStatusChange).toHaveBeenCalledTimes(statusCalls);
		expect(service.getStatus()).toEqual(statusBefore);
	}

	function clearSideEffectSpies(): void {
		for (const spy of sideEffectSpies) spy.mockClear();
	}

	it("finishes teardown, reports off with a leftover listener, and rejects", async () => {
		svc = await startPairedService();
		await failStop(svc);
		expect(svc.getStatus()).toMatchObject({
			enabled: false,
			listening: true,
			residualListener: true,
			addr: null,
			port: null,
			lastError: "EBUSY",
			relay: "off",
			pairing: "idle",
		});
	});

	it("control: on a live bridge the pairing and paired-peer frames do reach their handlers", async () => {
		svc = await startPairedService();
		deliverFrame(pairRequestFrame);
		expect(svc.getStatus().sas).not.toBeNull();
		deliverFrame(pairedPeerFrame);
		await vi.waitFor(() => expect(acting.pause).toHaveBeenCalledTimes(1));
	});

	it("after a failed stop, pairing and paired-peer frames are dropped with no side effects", async () => {
		svc = await startPairedService();
		await failStop(svc);
		clearSideEffectSpies();
		await expectLeftoverListenerInert(svc);
	});

	it("re-enable with a listener that still will not close opens no new listener, and frames are still dropped", async () => {
		svc = await startPairedService();
		await failStop(svc);
		await expect(svc.setEnabled(true)).rejects.toThrow(
			"previous listener did not close",
		);
		expect(createLanWebSocketHost).toHaveBeenCalledTimes(1);
		expect(svc.getStatus()).toMatchObject({
			enabled: true,
			listening: true,
			residualListener: true,
			addr: null,
			port: null,
			lastError: "previous listener did not close",
		});
		clearSideEffectSpies();
		await expectLeftoverListenerInert(svc);
	});

	it("re-enable after the leftover close succeeds starts normally", async () => {
		svc = await startPairedService();
		await failStop(svc);
		lanState.closeError = null;
		await svc.setEnabled(true);
		expect(createLanWebSocketHost).toHaveBeenCalledTimes(2);
		expect(svc.getStatus()).toMatchObject({
			enabled: true,
			listening: true,
			residualListener: false,
			lastError: null,
		});
	});

	it("closeResidualListener() resolves true when there is nothing to close", async () => {
		svc = makeService();
		expect(await svc.closeResidualListener()).toBe(true);
		await svc.start();
		expect(await svc.closeResidualListener()).toBe(true);
		expect(lanClose).not.toHaveBeenCalled();
	});

	it("closeResidualListener() clears the leftover and lastError and emits status when the close succeeds", async () => {
		svc = await startPairedService();
		await failStop(svc);
		lanState.closeError = null;
		const statusCalls = onStatusChange.mock.calls.length;
		expect(await svc.closeResidualListener()).toBe(true);
		expect(svc.getStatus()).toMatchObject({
			enabled: false,
			listening: false,
			residualListener: false,
			lastError: null,
		});
		expect(onStatusChange).toHaveBeenCalledTimes(statusCalls + 1);
	});

	it("closeResidualListener() resolves false without rejecting when the close throws again", async () => {
		svc = await startPairedService();
		await failStop(svc);
		await expect(svc.closeResidualListener()).resolves.toBe(false);
		expect(svc.getStatus()).toMatchObject({
			listening: true,
			residualListener: true,
		});
	});

	it("a second stop() with a leftover listener retries the close once and does not throw", async () => {
		svc = await startPairedService();
		await failStop(svc);
		await expect(svc.stop()).resolves.toBeUndefined();
		expect(lanClose).toHaveBeenCalledTimes(2);
		expect(svc.getStatus()).toMatchObject({
			enabled: false,
			listening: true,
			residualListener: true,
		});
	});

	it("turning off after a failed re-enable settles off, keeping the leftover and its error", async () => {
		svc = await startPairedService();
		await failStop(svc);
		await expect(svc.setEnabled(true)).rejects.toThrow(
			"previous listener did not close",
		);
		await expect(svc.setEnabled(false)).resolves.toBeUndefined();
		expect(lanClose).toHaveBeenCalledTimes(3);
		expect(svc.getStatus()).toMatchObject({
			enabled: false,
			listening: true,
			residualListener: true,
			lastError: "previous listener did not close",
		});
		clearSideEffectSpies();
		await expectLeftoverListenerInert(svc);
	});
});

describe("XbpHostService start failure after the listener opens", () => {
	const onStatusChange = vi.fn();

	// An unreadable paired-device file makes start() throw after the LAN
	// listener already exists.
	function makeServiceWithUnreadablePairedDevice(): XbpHostService {
		const dir = mkdtempSync(join(tmpdir(), "xbp-start-failure-"));
		writeFileSync(join(dir, "paired-device.enc"), "not json");
		return makeService({ dir, onStatusChange });
	}

	function expectNoFrameSideEffects(service: XbpHostService): void {
		const statusCalls = onStatusChange.mock.calls.length;
		const statusBefore = service.getStatus();
		expect(() => deliverFrame(new Uint8Array([1, 2, 3]))).not.toThrow();
		expect(lanSend).not.toHaveBeenCalled();
		expect(onStatusChange).toHaveBeenCalledTimes(statusCalls);
		expect(service.getStatus()).toEqual(statusBefore);
	}

	beforeEach(() => {
		onStatusChange.mockClear();
	});

	it("closes the listener it opened and reports enabled but not listening", async () => {
		svc = makeServiceWithUnreadablePairedDevice();
		await expect(svc.setEnabled(true)).rejects.toThrow();
		expect(createLanWebSocketHost).toHaveBeenCalledTimes(1);
		expect(lanClose).toHaveBeenCalledTimes(1);
		const status = svc.getStatus();
		expect(status).toMatchObject({
			enabled: true,
			listening: false,
			residualListener: false,
			addr: null,
			port: null,
			paired: false,
			pairing: "idle",
			relay: "off",
		});
		expect(status.lastError).toEqual(expect.any(String));
		expectNoFrameSideEffects(svc);
	});

	it("keeps a listener it cannot close as an inert leftover", async () => {
		svc = makeServiceWithUnreadablePairedDevice();
		lanState.closeError = new Error("EBUSY");
		await expect(svc.setEnabled(true)).rejects.toThrow();
		expect(lanClose).toHaveBeenCalledTimes(1);
		const status = svc.getStatus();
		expect(status).toMatchObject({
			enabled: true,
			listening: true,
			residualListener: true,
			addr: null,
			port: null,
		});
		// The start error explains the fault, not the close error.
		expect(status.lastError).not.toBe("EBUSY");
		expect(status.lastError).toEqual(expect.any(String));
		expectNoFrameSideEffects(svc);
	});

	it.each([
		{ name: "listener closed", closeError: null },
		{ name: "listener left open", closeError: new Error("EBUSY") },
	])(
		"a relay URL saved after the failure is not registered until a start succeeds ($name)",
		async ({ closeError }) => {
			const RELAY = "wss://relay.example.com";
			const dir = mkdtempSync(join(tmpdir(), "xbp-start-failure-"));
			const pairedDevicePath = join(dir, "paired-device.enc");
			writeFileSync(pairedDevicePath, "not json");
			const h = relayHarness();
			svc = makeService({
				dir,
				onStatusChange,
				relaySocketFactory: h.factory,
				relayJitter: () => 1,
			});
			lanState.closeError = closeError;
			await expect(svc.setEnabled(true)).rejects.toThrow();

			svc.applyRelayBaseUrl(RELAY);
			expect(h.dialed).toEqual([]);
			expect(svc.getStatus().relay).toBe("off");

			// Off and on again with the fault gone: the saved URL registers now.
			lanState.closeError = null;
			rmSync(pairedDevicePath);
			await svc.setEnabled(false);
			expect(h.dialed).toEqual([]);
			await svc.setEnabled(true);
			expect(svc.getStatus()).toMatchObject({
				enabled: true,
				listening: true,
				residualListener: false,
			});
			expect(h.dialed).toEqual([`${RELAY}/host`]);
			h.register();
			expect(svc.getStatus().relay).toBe("registered");
		},
	);

	it("turning off after either failure settles and a later start can succeed", async () => {
		svc = makeServiceWithUnreadablePairedDevice();
		lanState.closeError = new Error("EBUSY");
		await expect(svc.setEnabled(true)).rejects.toThrow();
		await expect(svc.setEnabled(false)).resolves.toBeUndefined();
		expect(svc.getStatus()).toMatchObject({
			enabled: false,
			listening: true,
			residualListener: true,
		});
		lanState.closeError = null;
		await expect(svc.setEnabled(true)).rejects.toThrow();
		expect(svc.getStatus()).toMatchObject({
			enabled: true,
			listening: false,
			residualListener: false,
		});
	});
});
