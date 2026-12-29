import { McpToolError } from "./errors.js";

/**
 * Returns `value` when a command will read it as a plain operand (a path, a
 * host), and throws when the command would read it as an option instead.
 *
 * `execFile` keeps a shell out of it, but not the command's own option parser:
 * a "path" of `-delete` makes find delete files, and a "source" of
 * `--rsh=<command>` makes rsync run one. Use this for every operand that comes
 * from a tool call, with `--` as well where the command supports it.
 * A real path that starts with a dash can be given as `./-name`.
 */
export function operand(value: string, label: string): string {
  if (value === "" || value.startsWith("-")) {
    throw new McpToolError(
      `${label} must not be empty or start with "-"`,
      `write a path that starts with a dash as "./-name"`
    );
  }
  return value;
}
