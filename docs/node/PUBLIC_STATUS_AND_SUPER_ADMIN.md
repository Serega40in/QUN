# QUN public status and Super Admin gateway

## Public network status
Deploy the `qun-network-public-status` Supabase Edge Function. It is GET-only and returns aggregate counts/capacity only. It deliberately omits node IDs, names, platform labels, last-seen timestamps, reward balances, enrollment details, object contents, and management actions. It does not settle or mint rewards as a side effect. The public view is a monitoring view, not proof of a fully public peer-to-peer network.

Endpoint:
`https://<project-ref>.supabase.co/functions/v1/qun-network-public-status`

## Super Admin
Deploy `qun-super-admin` and set the server-side Supabase secret `QUN_SUPER_ADMIN_USER_IDS` to a comma-separated allowlist of Supabase Auth user UUIDs. Do not put this list or the service-role key in the web app. The request must carry a valid Supabase access token; the function verifies it server-side and then checks the exact user ID against the allowlist. An authenticated user who is not allowlisted receives 403.

The initial gateway is intentionally **read-only**. It supports `overview` and `nodes` actions only. It does not yet start/stop compute, alter quotas, transfer data, revoke nodes, or change rewards. Management commands must be added individually with server-side authorization, audit logging, rate limits, explicit confirmation for disruptive actions, and a reversible owner-consent flow.

## Android and Windows device consent
A node must not silently grant control of its owner’s device. The owner-facing app should have separate toggles for status-only, compute contribution, storage contribution, file transfer, and interactive device control. Each scope must explain what it permits, show current grants and connected administrators, and provide immediate revoke/pause controls. Android protected capabilities (Accessibility, screen capture, notification access, installing packages, and similar special access) require the user to grant them in Android Settings/system prompts; the app must never bypass those prompts or grant itself device-owner/root privileges. APK updates and installation require the device owner’s confirmation.

## Deployment checklist
1. Deploy both functions through the authenticated Supabase CLI/project workflow.
2. Configure `QUN_SUPER_ADMIN_USER_IDS` as a server-side secret using the intended administrator’s Supabase Auth UUID.
3. Test the public function without a session and confirm that only aggregates are returned.
4. Test the admin function with no token (401), a regular user (403), and the allowlisted admin (200).
5. Confirm that the existing node API remains bound to loopback and that no router port-forwarding is enabled.
6. Only after these checks, publish a static public status page that calls the public endpoint. Do not expose local `/health`, `/capacity`, `/objects`, or compute endpoints directly to the internet.
7. Add management actions separately after tests and review. Public paid packages are a later phase; no billing or rewards are enabled by this change.
