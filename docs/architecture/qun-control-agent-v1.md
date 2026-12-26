# QUN Control Agent v1 — implementation plan

**Status:** implementation branch `feat/qun-control-agent-v1`; not deployed.
**Audit date:** 2026-12-26.

## Goal

Build a first-party, model-neutral device-control layer for QUN. A Windows device runs a visible, owner-controlled agent. ChatGPT, Claude, QUN AI and other approved clients use the same typed API/MCP tools; no client depends on Desktop Commander.

## Reuse before rewrite

- `supabase/functions/qun-agent-core` remains the control plane for identity, device registry, command queue, leases, results and MCP.
- `qun_agent_devices`, `qun_agent_commands` and `qun_agent_pairing_codes` are the existing registry/queue. Preserve owner binding, token hashes, single-use pairing and revocation.
- `apps/qun-desktop-agent` is a local Electron AI/browser application. Its current Core integration pairs and sends heartbeat, but does not execute Core queue commands.
- `services/qun-node/desktop` is a useful reference for an Electron tray wrapper, explicit autostart settings and local worker lifecycle. It is not a remote-control agent.
- PR #95 (`feature/qun-agent-bridge-v0.1`) contains reusable browser bridge code and a polling worker, but its Windows cloud worker authenticates with a shared `QUN_AGENT_DEVICE_KEY` and only supports browser actions. Do not copy that shared-secret fleet model into Windows control.

## First vertical slice (MVP)

Windows 10/11, tested first on one owner-controlled PC, then a second PC:

1. Pair the device to the signed-in QUN ID with a short-lived, single-use code. Store only a token hash in the cloud and the device token in Windows-protected storage.
2. Connect outbound over HTTPS only. No router port forwarding or inbound listener.
3. Heartbeat and report a small, privacy-conscious system inventory.
4. Support only typed read-only actions initially: `system.get_info` and `system.list_processes`. Bound timeouts, output size and result schema. Do not return process command lines, environment variables, secrets or browser cookies.
5. Present a visible tray/status indicator, local pause/stop control, and an explicit owner opt-in for start-at-login.
6. Write a local audit record and cloud result for each requested action. Revoke a device independently.

## Security model

- Per-device authentication and owner binding; never a shared fleet secret in an endpoint.
- Default deny: a device can execute only capabilities explicitly registered for it.
- Read-only diagnostics are the only initial remote operations.
- No generic shell / PowerShell command endpoint, arbitrary code execution, process termination, registry/firewall changes, installation, file mutation, credential or key collection.
- Later write/control operations must be separate typed capabilities with a clear local approval dialog and auditable expiry.
- Visible tray/session state, owner-controlled pause, uninstall and token revocation.
- Treat all cloud messages and model-generated plans as untrusted input. Validate on both server and device.

## Separate workstreams

- **System agent:** native typed tools and lifecycle.
- **Browser bridge:** retain the existing Chrome extension and browser-specific permissions.
- **Remote screen:** evaluate a maintained open-source remote-desktop engine (for example RustDesk OSS) as a separate module. Keep view-only and interactive control permissions separate; check licensing and relay costs before packaging or promising Internet reachability.
- **MCP adapter:** publish only the same allow-listed typed actions to compatible AI clients. The device agent must not depend on MCP or on a specific model.

## Audit blockers before server changes

1. The deployed Supabase Edge Function `qun-agent-core` is version 13 and contains newer QUN ID/owner-bound code than the copy currently on GitHub `main`. Reconcile source before changing or deploying it.
2. The live `qun_agent_commands_action_check` constraint currently permits browser actions only. A server-side allowlist update alone will not enable system actions; a reviewed migration is required.
3. The live database has applied agent migrations, but the corresponding SQL files are missing from GitHub `main`. Restore/reconcile migration history before schema changes.
4. Current registered Core devices are browser/Android only. The Windows computers seen in Desktop Commander are not yet registered QUN Windows agents.

## Acceptance checks

- Pairing code expires and cannot be reused.
- Token is never logged or returned after pairing; revocation blocks the device.
- No inbound network listener is opened by the agent.
- Heartbeat goes stale/offline after the defined freshness window.
- Valid read-only actions complete with bounded outputs; malformed/unknown actions fail closed.
- The agent recovers from network loss and process restart without duplicate execution.
- Tests verify owner isolation, token rejection, capability enforcement, timeout/output caps and audit redaction.
- First pilot is installed only on a test PC; no production staff machine is changed until the owner approves rollout.

## Rollout

1. Reconcile deployed Core source and historical migrations into this branch.
2. Implement and test the Windows read-only worker and local tray lifecycle.
3. Add a Windows-specific pairing/capability path and typed Core actions in a reviewed migration.
4. Verify end-to-end on one test PC, then a second.
5. Add explicitly approved file/browser/system mutations only after the read-only slice is stable.
6. Add the separate remote-screen engine and AI/MCP adapters; replace Desktop Commander only after feature-parity checks.
