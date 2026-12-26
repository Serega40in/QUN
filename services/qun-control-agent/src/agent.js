import { actionPolicy, boundResult, validateCommand } from "./operations.js";
import { executeReadOnlyAction } from "./system.js";

/** Executes one already-claimed command. Cloud transport and the local tray are separate adapters. */
export async function executeClaimedCommand(rawCommand, { executeAction = executeReadOnlyAction, audit = () => {} } = {}) {
  const command = validateCommand(rawCommand);
  const policy = actionPolicy(command.action);
  const startedAt = new Date().toISOString();
  audit({ event: "command.started", commandId: command.command_id, action: command.action, at: startedAt });

  try {
    const result = await executeAction(command.action, command.args);
    const bounded = boundResult(result, policy.maxResultBytes);
    audit({ event: "command.succeeded", commandId: command.command_id, action: command.action, at: new Date().toISOString() });
    return { commandId: command.command_id, status: "succeeded", result: bounded };
  } catch (error) {
    const message = String(error?.message ?? error).slice(0, 1000);
    audit({ event: "command.failed", commandId: command.command_id, action: command.action, at: new Date().toISOString(), reason: message });
    return { commandId: command.command_id, status: "failed", error: message };
  }
}

export { validateCommand };
