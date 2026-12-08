# Desktop Control MVP plan

## Product outcome
From a browser on another device, the owner can select a paired Windows computer, see its online state, open a visual session, and use a separate permissioned tools panel for safe diagnostics and approved actions.

## MVP scope

### Included
- Windows 10/11 first; one computer during the first end-to-end test.
- Device pairing using a short-lived one-time code.
- Online/offline heartbeat and basic system inventory.
- Read-only diagnostics by default.
- Visual desktop session with explicit consent and visible session status.
- Browser-based dashboard responsive to phone and desktop.
- Session revocation and an audit log.
- Later: allowlisted commands with per-action confirmation and timeouts.

### Not included in first milestone
- Silent installation or hidden/persistent access.
- Unrestricted remote shell, arbitrary PowerShell, credential collection or keylogging.
- Remote UAC bypass, security-software disabling, or unattended control without explicit owner configuration.
- Public multi-tenant deployment before security review.

## Suggested free-first stack

| Layer | Initial choice | Reason |
|---|---|---|
| Dashboard | Plain TypeScript + Vite, or static HTML for first prototype | Fast, lightweight, no paid UI service |
| Windows agent | Rust + Tokio; Windows APIs behind a small adapter | Single native executable, async network handling |
| Control plane | Cloudflare Workers + Durable Objects for pairing/presence/signaling, if free limits fit | Free tier can host a small signaling MVP; never treat it as a video relay |
| Identity/data | Start with short-lived pairing tokens; evaluate Supabase Free only if persistent accounts are needed | Avoid introducing a database before needed |
| Visual remote desktop | Initially integrate/test RustDesk OSS or another maintained open-source engine | Screen capture, codecs, input and NAT traversal are complex; review licensing before embedding or redistributing |
| Build/test | GitHub Actions | Reproducible builds and automated checks |

**Important network reality:** WebRTC/STUN can establish direct sessions in many networks, but not all. Reliable access across restrictive NAT/firewalls can require a TURN relay or self-hosted relay server, which has bandwidth and hosting costs. Do not promise universal connectivity until tested. Cloudflare Workers are for signaling/control, not a general-purpose high-bandwidth screen relay.

## Milestones

### M0 — Verifiable scaffold (current)
- Isolated branch and project documentation.
- Interactive dashboard mockup, clearly marked as demo data.
- Read-only Windows inventory script.
- No external service calls or charges.

### M1 — Local Windows agent
- Stable device ID generated locally and stored with restrictive ACLs.
- Agent sends only heartbeat + approved inventory to a configured endpoint.
- Configurable endpoint; TLS required outside localhost.
- Logs redact tokens and sensitive data.
- Tests for malformed messages and invalid pairing.

### M2 — Pairing and control plane
- One-time pairing code, short expiration, single-use.
- Device identity bound to a public-key fingerprint.
- WebSocket presence and session signaling.
- Owner can revoke device/session immediately.
- Rate limits and audit events.

### M3 — Visual control
- Test maintained remote-desktop engine on a device owned by the user.
- Visible consent banner and session indicator.
- View-only mode and control mode separated.
- Screen sharing / input controls only enabled after explicit authorization.
- Validate latency, reconnect behavior, clipboard policy and multi-monitor handling.

### M4 — Safe system tools
- Typed operations such as `get_system_info`, `list_processes`, `open_url`, and `read_log`; no generic arbitrary command endpoint by default.
- Each operation has an input schema, timeout, output cap and audit record.
- Destructive or privileged actions require a second confirmation on the target device.

### M5 — Internet pilot
- HTTPS dashboard, authenticated owner, key rotation and session expiry.
- Test on home Wi-Fi, mobile hotspot and restrictive network.
- If direct connectivity fails, evaluate a relay and document actual cost before enabling it.
- Security review before unattended or multi-device deployment.

## Security baseline
- Outbound-only agent connection; no inbound router port forwarding as a default.
- TLS for control traffic; end-to-end encryption for visual sessions where supported by the selected engine.
- Never store passwords, browser cookies or private keys in the dashboard.
- Separate view-only, interactive-control and system-tools permissions.
- Default deny; narrow allowlist; bounded output and execution time.
- Short-lived session tokens; revoke on logout, device removal or expiry.
- Audit pairing, connection, input-control enablement and tool invocation.
- A clear uninstall/offline switch controlled by the owner.

## Acceptance tests
1. Inventory script runs on Windows PowerShell 5.1 and emits valid JSON without changing system state.
2. Dashboard works at phone and desktop widths and labels sample data as simulated.
3. An unpaired client cannot query device state.
4. Expired/reused pairing codes are rejected.
5. Revocation terminates active sessions.
6. View-only sessions cannot send mouse/keyboard input.
7. Unsupported tool names and malformed payloads are rejected.
8. No secrets appear in logs or client-side bundles.
9. End-to-end internet access is only called complete after testing direct and relayed paths.

## Open technical decision
Use RustDesk OSS as a separate remote-desktop engine during the first pilot, rather than reimplementing video capture and input. Before packaging or redistributing any component, review its license and attribution obligations. The dashboard and control plane remain our own code.
