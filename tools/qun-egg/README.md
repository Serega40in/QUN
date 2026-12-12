# QUN Egg 0.1 — безопасный цикл развития

QUN Egg is a local, opt-in project auditor for the QUN workspace. It checks the local QUN Node, resource headroom, repository state and test suite, then writes a dated Markdown report.

## Current scope
- Checks `http://127.0.0.1:8787/health` and integrity status.
- Records CPU/RAM availability, repository HEAD and local changes.
- Runs the Node test suite only when at least 2.5 GiB RAM is free; otherwise it records why tests were skipped.
- Writes reports to `%LOCALAPPDATA%/QUN/Egg/reports` on Windows by default. Override with `QUN_DATA_ROOT`.
- Runs once on launch; with `--daemon`, it repeats at 09:00 local time each day.

## Safety boundaries
- No automatic source-code edits, commits, pushes, releases, public port binding, reward issuance, or money actions.
- Improvement items are proposals. Future code-generation should write a candidate branch/worktree, run tests, compare diffs, and require explicit owner approval before merging or deploying.
- The 14.7 GiB model considered for QUN does not fit safely into an 8 GiB computer. The agent does not start models automatically; set `QUN_MODEL_SIZE_GB` to evaluate a different model size.

## Run

```powershell
node tools/qun-egg/egg.mjs
node tools/qun-egg/egg.mjs --daemon
```

The daemon should be launched by the user's normal startup mechanism, not installed as a hidden system service.