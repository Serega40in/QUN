/**
 * The device-side action contract. This is intentionally narrower than a shell.
 * Server and client must validate the same operation names and argument shapes.
 */
export const ACTIONS = Object.freeze({
  "system.get_info": Object.freeze({ permission: "system.read", timeoutMs: 8_000, maxResultBytes: 16_384 }),
  "system.list_processes": Object.freeze({ permission: "system.read", timeoutMs: 10_000, maxResultBytes: 32_768 }),
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_COMMAND_BYTES = 16_384;

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

export function validateCommand(command) {
  if (!isPlainObject(command)) throw new TypeError("Command must be a JSON object.");
  if (!UUID_RE.test(String(command.command_id ?? ""))) throw new TypeError("Invalid command_id.");
  if (typeof command.device_id !== "string" || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(command.device_id)) {
    throw new TypeError("Invalid device_id.");
  }
  if (typeof command.action !== "string" || !Object.hasOwn(ACTIONS, command.action)) {
    throw new TypeError("Unsupported action.");
  }
  const args = command.args ?? {};
  if (!isPlainObject(args)) throw new TypeError("Command args must be an object.");

  switch (command.action) {
    case "system.get_info":
      if (Object.keys(args).length !== 0) throw new TypeError("system.get_info does not accept arguments.");
      break;
    case "system.list_processes":
      if (Object.keys(args).some((key) => key !== "limit")) throw new TypeError("Unsupported system.list_processes argument.");
      if (args.limit !== undefined && (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100)) {
        throw new TypeError("limit must be an integer from 1 to 100.");
      }
      break;
    default:
      throw new TypeError("Unsupported action.");
  }

  if (byteLength(command) > MAX_COMMAND_BYTES) throw new TypeError("Command exceeds the size limit.");
  return { command_id: command.command_id, device_id: command.device_id, action: command.action, args };
}

export function boundResult(value, maxBytes) {
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json, "utf8") > maxBytes) throw new RangeError("Action result exceeds its output limit.");
  return JSON.parse(json);
}

export function actionPolicy(action) {
  const policy = ACTIONS[action];
  if (!policy) throw new TypeError("Unsupported action.");
  return policy;
}
