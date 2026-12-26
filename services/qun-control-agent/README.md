# QUN Control Agent Core — first read-only slice

This package defines the first device-side action contract for QUN Control. It is not yet a Windows installer or a deployed cloud agent.

## Included

- Strict typed command validation.
- Two read-only capabilities: system.get_info and system.list_processes.
- Windows process inventory through a fixed, non-interpolated PowerShell script launched with execFile (never a shell command supplied by an AI or user).
- Output limits, command-size limits and audit callback hooks.
- HTTPS-only PULT client using a per-device bearer token; heartbeat, peek, claim, result and disconnect methods.
- Outbound-only worker loop with reconnect backoff.
- Node.js built-in tests; no runtime npm dependencies.

## Deliberately excluded

No arbitrary shell/PowerShell endpoint, file mutation, process termination, registry/firewall changes, credential or browser-cookie access, remote screen, unattended interactive control, or cloud token management. Those require separate modules, explicit local consent and additional review.

## Development

Requires Node.js 20+.

    npm ci
    npm test
    npm run check

The cloud client and worker are implemented against the per-device PULT protocol, but are not yet wired to a Windows tray app or provisioned with a device token. Do not point this package at production until the Windows-specific Core changes and required database migration are reviewed and deployed.
