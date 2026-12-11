import {
	createNodeSodiumBackend,
	deriveHostId,
	fromHex,
	toHex,
	type Identity,
	type PairingOffer,
	type SodiumBackend,
} from "@xavier/xbp/node";
import type { SessionReportResult } from "@ai-creed/command-contract";
import { XbpIdentityStore, type SecureStorage } from "./xbp-identity-store.js";
import {
	XbpPairedDeviceStore,
	type PairedDevice,
} from "./xbp-paired-device-store.js";
import { XbpAuditSink } from "./xbp-audit-sink.js";
import { NEW_PAIRING_GRANTS, grantsForStoredDevice } from "./xbp-grants.js";
import { XbpPairingHost } from "./xbp-pairing-host.js";
import { WebSocket } from "ws";
import {
	createLanWebSocketHost,
	primaryLanIPv4,
	tailscaleIPv4,
	wsToAttachable,
} from "./lan-websocket-transport.js";
import type { AttachableSocket } from "./attachable-transport.js";
import {
	createRelayRegistration,
	wsRelaySocket,
	type RelayControlSocket,
	type RelayRegistrationState,
} from "./relay-registration.js";
import { XbpPeerSession, type PtyInspectBinding } from "./xbp-peer-session.js";
import type { XbpActingExecutor } from "./xbp-acting-executor.js";
import type { XbpPtyInputExecutor } from "./xbp-pty-input-executor.js";
import type { XbpPushTokenStore } from "./xbp-push-token-store.js";
import type { PushTokenHandlers } from "./xbp-push-token-handlers.js";

export interface XbpStatus {
	enabled: boolean;
	listening: boolean;
	// A listener that a stop failed to close is still open. It is inert, and
	// `listening` stays true while it exists.
	residualListener: boolean;
	addr: string | null;
	port: number | null;
	paired: boolean;
	sas: string | null;
	pairing: "idle" | "awaiting-scan" | "awaiting-sas";
	offer: string | null;
	offerExpiresAt: number | null;
	pairedAt: number | null;
	grantedPermissions: string[] | null;
	lastError: string | null;
	// Off-LAN relay reachability (umbrella §6): "off" when no relay base is
	// configured or registration is torn down, "retrying" while connecting or in
	// backoff, "registered" once the relay accepts the host.
	relay: "off" | "retrying" | "registered";
}

// Suppress-while-connected window (child spec §3 gate 2): an authenticated
// capability call bound to a still-open socket within this window means the
// phone demonstrably hears about changes — pinging it would be noise.
export const PUSH_WAKE_CONNECTED_WINDOW_MS = 45_000;

// Pure predicate: stamp must exist, its SPECIFIC socket must still be open
// (a scanner's socket has a different generation and never matches), and the
// call must be recent. Exported for direct unit testing.
export function isLiveConnection(
	stamp: { generation: number; at: number } | null,
	isSocketLive: (generation: number) => boolean,
	now: number,
): boolean {
	if (!stamp) return false;
	if (!isSocketLive(stamp.generation)) return false;
	return now - stamp.at <= PUSH_WAKE_CONNECTED_WINDOW_MS;
}

export class XbpHostService {
	private backend: SodiumBackend | null = null;
	private identity: Identity | null = null;
	private audit: XbpAuditSink | null = null;
	private pairingHost: XbpPairingHost | null = null;
	private lan: Awaited<ReturnType<typeof createLanWebSocketHost>> | null = null;
	// Kept apart from `lan` so nothing routes frames to it or treats it as live.
	private residualLan: typeof this.lan = null;
	private peerSession: XbpPeerSession | null = null;
	private pairedStore: XbpPairedDeviceStore;
	private pairedDevice: PairedDevice | null = null;
	private unsubscribe: (() => void) | null = null;
	private enabled = false;
	private killSwitchOn = false;
	private pendingOffer: { payload: string; expiresAt: number } | null = null;
	private offerExpiryTimer: ReturnType<typeof setTimeout> | null = null;
	private lastError: string | null = null;
	// Source of truth for the relay candidate URL advertised in pairing
	// offers; mutated by applyRelayBaseUrl.
	private relayBaseUrl: string;
	// Optional direct reach hostname (Tailscale MagicDNS name or 100.x IP)
	// advertised as a second offer candidate; env-var plumbed only, no
	// live-apply.
	private reachHost: string;
	// Live relay control-channel registration (null while off). relayState is the
	// last state the machine reported; getStatus() collapses it to the coarse
	// three-value XbpStatus.relay.
	private relayRegistration: ReturnType<typeof createRelayRegistration> | null =
		null;
	private relayState: RelayRegistrationState = "off";

	constructor(
		private readonly opts: {
			dir: string;
			secureStorage: SecureStorage;
			getSessionReport: () => Promise<SessionReportResult>;
			subscribeChanges: (cb: () => void) => () => void;
			onStatusChange?: () => void;
			acting?: XbpActingExecutor;
			pushTokenStore?: XbpPushTokenStore;
			pushTokenHandlers?: PushTokenHandlers;
			ptyInspect?: PtyInspectBinding;
			ptyInput?: XbpPtyInputExecutor;
			now?: () => number;
			initialRelayBaseUrl?: string;
			initialReachHost?: string;
			// Test seams: script the relay control channel and accept-dial without
			// touching the network. Production leaves these undefined and uses the
			// real ws-backed defaults.
			relaySocketFactory?: (url: string) => RelayControlSocket;
			relayJitter?: () => number;
			relayAcceptDial?: (
				url: string,
				attach: (socket: AttachableSocket) => void,
			) => void;
		},
	) {
		this.pairedStore = new XbpPairedDeviceStore({
			dir: opts.dir,
			secureStorage: opts.secureStorage,
		});
		this.relayBaseUrl = opts.initialRelayBaseUrl ?? "";
		this.reachHost = opts.initialReachHost ?? "";
	}

	private emitStatusChange(): void {
		this.opts.onStatusChange?.();
	}

	private now(): number {
		return (this.opts.now ?? Date.now)();
	}

	// Replace or clear the pending offer, keeping the expiry timer in lockstep
	// so the UI flips back to idle without polling when the offer dies.
	private setPendingOffer(
		offer: { payload: string; expiresAt: number } | null,
	): void {
		if (this.offerExpiryTimer) {
			clearTimeout(this.offerExpiryTimer);
			this.offerExpiryTimer = null;
		}
		this.pendingOffer = offer;
		if (offer) {
			const delay = Math.max(0, offer.expiresAt - this.now());
			const timer = setTimeout(() => {
				this.offerExpiryTimer = null;
				this.pendingOffer = null;
				this.emitStatusChange();
			}, delay);
			timer.unref?.();
			this.offerExpiryTimer = timer;
		}
	}

	// Fresh pairing host: drops the pending peer, pending offer token, and
	// lastSas in one move with zero audit noise (unpair spec §3.2). The vendor
	// host clears lastSas on NEITHER confirm outcome, so both paths need this.
	private resetPairingHost(): void {
		if (this.pairingHost) {
			this.pairingHost = new XbpPairingHost({
				backend: this.backend!,
				identity: this.identity!,
				audit: this.audit!,
				now: this.opts.now,
			});
			this.pairingHost.killSwitch = this.killSwitchOn;
		}
	}

	private recordFailure(err: unknown): void {
		this.lastError = err instanceof Error ? err.message : String(err);
		this.emitStatusChange();
	}

	async start(): Promise<{
		listening: boolean;
		addr: string | null;
		port: number | null;
	}> {
		try {
			if (this.residualLan && !(await this.closeResidualListener())) {
				throw new Error("previous listener did not close");
			}
			this.backend ??= await createNodeSodiumBackend();
			this.audit = new XbpAuditSink({
				dir: this.opts.dir,
				now: this.opts.now,
			});
			// Fail-closed: the store throws XbpSecureStorageUnavailableError if encryption is off.
			// AC6: audit the refusal before re-throwing so the rejection is traceable.
			let loaded: ReturnType<XbpIdentityStore["load"]>;
			try {
				loaded = new XbpIdentityStore({
					dir: this.opts.dir,
					backend: this.backend,
					secureStorage: this.opts.secureStorage,
				}).load();
			} catch (err) {
				this.audit.append({
					cap: null,
					risk: null,
					outcome: "rejected",
					reason: "safe-storage-unavailable",
				});
				throw err;
			}
			this.identity = loaded.identity;

			this.pairingHost = new XbpPairingHost({
				backend: this.backend,
				identity: this.identity,
				audit: this.audit,
				now: this.opts.now,
			});
			this.pairingHost.killSwitch = this.killSwitchOn;
			const lan = await createLanWebSocketHost();
			this.lan = lan;
			this.peerSession = new XbpPeerSession({
				backend: this.backend,
				identity: this.identity,
				transport: lan.transport,
				audit: this.audit,
				getSessionReport: this.opts.getSessionReport,
				acting: this.opts.acting,
				pushToken: this.opts.pushTokenHandlers,
				ptyInspect: this.opts.ptyInspect,
				ptyInput: this.opts.ptyInput,
				now: this.opts.now,
				getInboundGeneration: () =>
					this.lan?.currentInboundGeneration() ?? null,
			});
			this.peerSession.setKillSwitch(this.killSwitchOn);

			// Route inbound frames to the pairing host; send its responses back, then
			// notify the UI so a freshly-computed SAS surfaces immediately. A frame
			// on a listener that is no longer this bridge's live one (stopping, or
			// left open by a failed close) is dropped without any side effect.
			lan.transport.onFrame((frame) => {
				const pairingHost = this.pairingHost;
				if (!this.enabled || this.lan !== lan || !pairingHost) return;
				const reply = pairingHost.handle(frame);
				if (reply) void lan.transport.send(reply);
				this.emitStatusChange();
			});

			// Re-attach a previously-paired device so a restart keeps the phone paired (AC2).
			this.pairedDevice = this.pairedStore.load();
			if (this.pairedDevice) {
				this.peerSession.attach(
					fromHex(this.pairedDevice.signPubHex),
					fromHex(this.pairedDevice.boxPubHex),
					grantsForStoredDevice(this.pairedDevice),
				);
			} else {
				// Device-forget path: today forgetting = removing paired-device.enc
				// (no in-app unpair until Arc C). A leftover push token must not
				// outlive the pairing that authorized it.
				this.opts.pushTokenStore?.clear();
			}

			this.unsubscribe = this.opts.subscribeChanges(() =>
				this.peerSession?.notifyChanged(),
			);
			this.enabled = true;
			this.lastError = null;
			// Bring the relay control channel up alongside the LAN listener. No-op
			// when no relay base is configured (byte-identical LAN-only path).
			this.startRelayRegistration();
			return { listening: true, addr: primaryLanIPv4(), port: lan.port };
		} catch (err) {
			await this.abandonPartialStart();
			this.recordFailure(err);
			throw err;
		}
	}

	// A start that fails after its listener opened must not leave that listener
	// serving: tear down what the attempt built and close the listener. One that
	// will not close is kept as an inert leftover, like after a failed stop.
	// `enabled` is left alone so a failed start still reads as on-but-faulted.
	private async abandonPartialStart(): Promise<void> {
		this.unsubscribe?.();
		this.unsubscribe = null;
		this.stopRelayRegistration();
		this.peerSession?.stop();
		this.peerSession = null;
		this.pairingHost = null;
		this.pairedDevice = null;
		this.setPendingOffer(null);
		const lan = this.lan;
		if (!lan) return;
		// Cleared before the close so the frame guard drops anything arriving
		// while it is in flight.
		this.lan = null;
		try {
			await lan.close();
		} catch {
			this.residualLan = lan;
		}
	}

	async startPairing(): Promise<PairingOffer> {
		try {
			const addr = primaryLanIPv4() ?? "127.0.0.1";
			const urls: [string, ...string[]] = [`ws://${addr}:${this.lan!.port}`]; // LAN always first (umbrella §6)
			const reach = this.reachHost.trim() || (tailscaleIPv4() ?? "");
			if (reach) urls.push(`ws://${reach}:${this.lan!.port}`); // Tailscale/direct reach — same live port
			if (this.relayBaseUrl) {
				const hostId = deriveHostId(
					this.backend!,
					this.identity!.sign.publicKey,
				);
				urls.push(`${this.relayBaseUrl}/connect/${hostId}`);
			}
			const offer = this.pairingHost!.createOffer({ urls });
			this.setPendingOffer({
				payload: JSON.stringify(offer),
				expiresAt: offer.expiresAt,
			});
			this.lastError = null;
			this.emitStatusChange();
			return offer;
		} catch (err) {
			this.recordFailure(err);
			throw err;
		}
	}

	confirmPairing(ok: boolean): boolean {
		try {
			const confirmed = this.pairingHost!.confirmPairing(ok);
			if (confirmed) {
				const peer = this.pairingHost!.activePeer();
				if (peer) {
					this.peerSession!.attach(peer.signPub, peer.boxPub, [
						...NEW_PAIRING_GRANTS,
					]);
					// A fresh pairing is a fresh device (or a reset one): it must not
					// inherit the previous registration. The new phone re-registers.
					this.opts.pushTokenStore?.clear();
					this.pairedDevice = {
						signPubHex: toHex(peer.signPub),
						boxPubHex: toHex(peer.boxPub),
						pairedAt: this.now(),
						grantedPermissions: [...NEW_PAIRING_GRANTS],
					};
					this.pairedStore.save(this.pairedDevice); // persist — survives restart (AC2)
				}
			}
			// Both outcomes: the vendor host never clears lastSas (accept keeps
			// it, reject keeps it), so without this swap getStatus() would report
			// paired:true with pairing:"awaiting-sas". Also kills the spent token.
			this.resetPairingHost();
			this.setPendingOffer(null);
			this.lastError = null;
			this.emitStatusChange();
			return confirmed;
		} catch (err) {
			this.recordFailure(err);
			throw err;
		}
	}

	async cancelPairing(): Promise<void> {
		try {
			this.resetPairingHost();
			this.setPendingOffer(null);
			this.audit?.append({
				cap: null,
				risk: null,
				outcome: "accepted",
				reason: "pairing-cancelled",
			});
			this.lastError = null;
			this.emitStatusChange();
		} catch (err) {
			this.recordFailure(err);
			throw err;
		}
	}

	async forgetDevice(): Promise<void> {
		try {
			this.peerSession?.detach();
			// Cancel any in-flight pairing: a stale Confirm must not complete after
			// the forget, and the pre-forget QR offer token must die (unpair spec §3.2).
			this.resetPairingHost();
			this.setPendingOffer(null);
			this.pairedDevice = null;
			this.pairedStore.clear();
			this.opts.pushTokenStore?.clear();
			this.audit?.append({
				cap: null,
				risk: null,
				outcome: "accepted",
				reason: "device-forgotten",
			});
			this.lastError = null;
			this.emitStatusChange();
		} catch (err) {
			this.recordFailure(err);
			throw err;
		}
	}

	getStatus(): XbpStatus {
		const sas = this.pairingHost?.lastSas ?? null;
		const offerLive =
			this.pendingOffer != null && this.pendingOffer.expiresAt > this.now();
		return {
			enabled: this.enabled,
			listening: this.lan != null || this.residualLan != null,
			residualListener: this.residualLan != null,
			addr: this.lan ? primaryLanIPv4() : null,
			port: this.lan?.port ?? null,
			paired: this.pairedDevice != null,
			sas,
			pairing:
				sas != null ? "awaiting-sas" : offerLive ? "awaiting-scan" : "idle",
			offer: offerLive ? this.pendingOffer!.payload : null,
			offerExpiresAt: offerLive ? this.pendingOffer!.expiresAt : null,
			pairedAt: this.pairedDevice?.pairedAt ?? null,
			grantedPermissions: this.pairedDevice?.grantedPermissions
				? [...this.pairedDevice.grantedPermissions]
				: null,
			lastError: this.lastError,
			relay:
				this.relayState === "registered"
					? "registered"
					: this.relayState === "off"
						? "off"
						: "retrying",
		};
	}

	// Push-wake suppress-while-connected gate (child spec §3 gate 2): true when
	// the last authenticated capability call is still bound to a socket that is
	// open right now, within the recency window. Consumed by Task 4's watcher.
	hasLivePhoneConnection(): boolean {
		if (!this.lan || !this.peerSession) return false;
		return isLiveConnection(
			this.peerSession.getLastAuthedConnection(),
			(generation) => this.lan!.isSocketLive(generation),
			this.now(),
		);
	}

	// Kill switch (child spec §5): gates capability execution on both the
	// pairing host (pre-pairing sealed frames) and the live peer session
	// (post-pairing capabilities), without touching the LAN listener, the
	// pairing host itself, or relay registration. killSwitchOn is the source
	// of truth re-applied at every (re)construction site — resetPairingHost()
	// and start() — so the flag survives an unpair, a re-pair, and a
	// stop()/start() cycle.
	setKillSwitch(on: boolean): void {
		this.killSwitchOn = on;
		if (this.pairingHost) this.pairingHost.killSwitch = on;
		this.peerSession?.setKillSwitch(on);
	}

	// Relay lifecycle audits are informational (umbrella §9): no capability, no
	// risk, always "accepted" — they record connectivity events, not access
	// decisions.
	private relayAudit(event: string, reason?: string): void {
		this.audit?.append({
			cap: null,
			risk: null,
			outcome: "accepted",
			level: "info",
			event,
			reason,
		});
	}

	// Bring up the relay control channel if a base URL is configured. Idempotent:
	// a live registration or an empty base is a no-op. Also a no-op unless the
	// bridge is fully started — a live listener and peer session, not just an
	// identity. setEnabled(true) sets enabled before start(), and a start can
	// fail before the identity loads or after the listener opened; registering
	// then would advertise a host whose every relayed session is closed on
	// arrival. The base URL is kept, and start() calls this again once the
	// listener and session exist, so registration comes up when the bridge does.
	private startRelayRegistration(): void {
		if (
			this.relayRegistration ||
			!this.relayBaseUrl ||
			!this.identity ||
			!this.backend ||
			!this.lan ||
			!this.peerSession
		)
			return;
		this.relayRegistration = createRelayRegistration({
			socketFactory: this.opts.relaySocketFactory ?? wsRelaySocket,
			signPubHex: toHex(this.identity!.sign.publicKey),
			sign: (bytes) =>
				this.backend!.sign(bytes, this.identity!.sign.privateKey),
			onIncomingSession: (acceptUrl) => this.dialRelayAccept(acceptUrl),
			onStateChange: (state) => {
				this.relayState = state;
				this.emitStatusChange();
			},
			audit: (e) => this.relayAudit(e.event, e.reason),
			setTimer: (cb, ms) => setTimeout(cb, ms),
			clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
			jitter: this.opts.relayJitter ?? Math.random,
		});
		this.relayRegistration.setBaseUrl(this.relayBaseUrl);
	}

	private stopRelayRegistration(): void {
		this.relayRegistration?.stop();
		this.relayRegistration = null;
		this.relayState = "off";
	}

	// Accept dial is a SEPARATE, binary XBP transport — it must not ride the
	// text-only relay control channel. One dial per token; failures are logged
	// and dropped (the relay expires the token; the phone retries via candidate
	// machinery — child spec §5).
	private dialRelayAccept(acceptUrl: string): void {
		if (this.opts.relayAcceptDial) {
			// Test seam: report the dial; the socket lands in lan.attach() exactly
			// as the real path does when the caller invokes attach(). If the bridge
			// was stopped between the incoming-session frame and this callback,
			// there is no lan to attach to — close the socket and skip the audit
			// (mirrors the real-path guard below).
			this.opts.relayAcceptDial(acceptUrl, (socket) => {
				if (!this.lan) {
					socket.close();
					return;
				}
				this.lan.attach(socket);
				this.relayAudit("relay-session-accepted");
			});
			return;
		}
		const ws = new WebSocket(acceptUrl);
		ws.on("open", () => {
			// stop() may have run between the incoming-session frame and this
			// socket opening; without a lan to attach to, close it rather than
			// leaking an open WebSocket and auditing a session that never landed.
			if (!this.lan) {
				ws.close();
				return;
			}
			this.lan.attach(wsToAttachable(ws));
			this.relayAudit("relay-session-accepted");
		});
		ws.on("error", (err) => {
			console.warn("[xbp-relay] accept dial failed:", err);
		});
	}

	// UI/settings entry point for changing the relay base at runtime. No-op on an
	// unchanged value; teardown on ""; restart on a new base (only while the
	// bridge is enabled). Always emits so the status surface reflects the change.
	applyRelayBaseUrl(url: string): void {
		if (url === this.relayBaseUrl) return;
		this.relayBaseUrl = url;
		this.stopRelayRegistration();
		if (this.enabled && url) this.startRelayRegistration();
		this.emitStatusChange();
	}

	async setEnabled(on: boolean): Promise<void> {
		try {
			if (on && !this.enabled) {
				this.enabled = true;
				await this.start();
			} else if (!on && this.enabled) {
				await this.stop();
			}
			// A leftover listener is still a fault; keep the error that explains it.
			if (!this.residualLan) this.lastError = null;
			this.emitStatusChange();
		} catch (err) {
			this.recordFailure(err);
			throw err;
		}
	}

	// One close attempt on a listener a stop failed to close. Resolves true when
	// none is left, false when the close threw again; never rejects.
	async closeResidualListener(): Promise<boolean> {
		const residual = this.residualLan;
		if (!residual) return true;
		try {
			await residual.close();
		} catch {
			return false;
		}
		if (this.residualLan === residual) this.residualLan = null;
		this.lastError = null;
		this.emitStatusChange();
		return true;
	}

	async stop(): Promise<void> {
		// Already off: only the leftover listener remains, and a close that fails
		// again still leaves the bridge stopped.
		if (!this.enabled && this.residualLan) {
			await this.closeResidualListener();
			return;
		}
		try {
			// First, so frames arriving while the listener closes (or after it
			// fails to close) are dropped.
			this.enabled = false;
			this.unsubscribe?.();
			this.unsubscribe = null;
			// Tear the relay control channel down with the bridge (child spec §5:
			// disable stops connectivity; kill-switch does not).
			this.stopRelayRegistration();
			this.peerSession?.stop();
			this.peerSession = null;
			this.pairingHost = null;
			this.setPendingOffer(null);
			const lan = this.lan;
			if (lan) {
				try {
					await lan.close();
				} catch (err) {
					this.residualLan = lan;
					throw err;
				} finally {
					this.lan = null;
				}
			} else if (this.residualLan) {
				await this.closeResidualListener();
			}
			if (!this.residualLan) this.lastError = null;
		} catch (err) {
			this.recordFailure(err);
			throw err;
		}
	}
}
