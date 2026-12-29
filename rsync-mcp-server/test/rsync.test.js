// A source or destination must not become an rsync option. Runs against the built output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildRsyncArgs } from "../dist/tools/rsync.js";

const base = { archive: true, verbose: false };

test("option-like operands are refused", () => {
  assert.throws(() => buildRsyncArgs({ ...base, source: "--rsh=sh -c id", destination: "h:/x" }));
  assert.throws(() => buildRsyncArgs({ ...base, source: "a", destination: "-e sh" }));
});

test("ordinary operands follow the end-of-options marker", () => {
  assert.deepEqual(buildRsyncArgs({ ...base, source: "a/", destination: "user@host:/b" }), ["-a", "--", "a/", "user@host:/b"]);
});
