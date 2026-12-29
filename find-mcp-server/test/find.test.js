// find_files and friends must not let a path become a find action. Runs against the built output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerFindTools, startPath } from "../dist/tools/find.js";

const tools = {};
registerFindTools({ tool: (name, _description, _schema, handler) => { tools[name] = handler; } });

test("a path cannot be a find action or expression", async () => {
  for (const bad of ["-delete", "--help", "(", "!", ""]) assert.throws(() => startPath(bad));
  const dir = mkdtempSync(join(tmpdir(), "find-mcp-test-"));
  const cwd = process.cwd();
  writeFileSync(join(dir, "keep.txt"), "x");
  process.chdir(dir);
  try {
    for (const name of ["find_files", "find_by_content", "find_duplicates"]) {
      const result = await tools[name]({ path: "-delete", pattern: "x", limit: 10, minsize: "+0c" });
      assert.equal(result.isError, true, name);
    }
    assert.ok(existsSync(join(dir, "keep.txt")));
  } finally {
    process.chdir(cwd);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("find_by_content finds text, and reads a dash pattern as text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "find-mcp-test-"));
  try {
    writeFileSync(join(dir, "a.txt"), "--needle\n");
    writeFileSync(join(dir, "b.md"), "--needle\n");
    const result = await tools.find_by_content({ path: dir, pattern: "--needle", name: "*.txt", type: "f" });
    assert.equal(result.content[0].text, join(dir, "a.txt"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
