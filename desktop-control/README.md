# Desktop Control — MVP

A standalone remote-management tool for computers, starting with Windows. This project is isolated on the `desktop-control-mvp` branch while the architecture is validated; it is not yet a production remote-access service.

## Goals
- A web dashboard usable from desktop and mobile browsers.
- A Windows agent installed explicitly by the computer owner.
- Two operating modes: visual desktop control and structured system tools.
- Secure outbound connectivity, device pairing, audit logs, revocable sessions.
- No paid infrastructure or subscriptions without explicit approval.

## Current prototype
- `prototype/index.html`: interactive UI mockup; device data and command responses are simulated locally. It does not connect to a real PC.
- `agent/windows/collect-info.ps1`: read-only local Windows inventory script. It does not execute remote commands or send data anywhere.
- `docs/MVP.md`: scope, stack, milestones, security model and acceptance tests.

## Proposed architecture
1. **Windows agent:** Rust service for device identity, heartbeats, permissions and an allowlisted command API.
2. **Visual channel:** integrate an established open-source remote-desktop engine first rather than inventing screen capture, input injection and codecs.
3. **Control plane:** small HTTPS/WebSocket service for pairing, presence and session signaling.
4. **Dashboard:** static web UI with a narrow API client; no secrets embedded in browser code.
5. **AI operator:** later, a policy-limited client that can request named actions and verify results.

## First local check
Open PowerShell on a Windows computer and run:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\agent\windows\collect-info.ps1
```

The script prints a JSON inventory to the terminal. Review it before sharing; it can include device and network details.

## Status
**Prototype stage.** No remote connection, authentication server, screen stream, mouse/keyboard control or remote command execution is implemented yet.
