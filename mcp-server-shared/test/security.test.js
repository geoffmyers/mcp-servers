// The HTTP transport's access rules and the operand check. Runs against the built output.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { request } from "node:http";
import express from "express";
import { operand, httpAccess, guardRequests } from "../dist/index.js";

test("operand refuses anything a command would read as an option", () => {
  for (const bad of ["", "-delete", "--rsh=sh"]) assert.throws(() => operand(bad, "path"));
  for (const good of ["/tmp", "./-name", "user@host:/srv"]) assert.equal(operand(good, "path"), good);
});

test("httpAccess serves this machine only unless a token is set", () => {
  assert.equal(httpAccess({}).host, "127.0.0.1");
  assert.throws(() => httpAccess({ MCP_HOST: "0.0.0.0" }), /MCP_AUTH_TOKEN/);
  assert.equal(httpAccess({ MCP_HOST: "0.0.0.0", MCP_AUTH_TOKEN: "t" }).host, "0.0.0.0");
});

async function status(env, headers) {
  const app = express();
  app.use(guardRequests(httpAccess(env)));
  app.post("/mcp", (_req, res) => res.status(200).end());
  const server = createServer(app).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    return await new Promise((resolve, reject) => {
      const req = request({ port: server.address().port, host: "127.0.0.1", path: "/mcp", method: "POST", headers }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on("error", reject);
      req.end();
    });
  } finally {
    server.close();
  }
}

test("without a token, only local non-browser requests pass", async () => {
  assert.equal(await status({}, {}), 200);
  assert.equal(await status({}, { Host: "localhost:3010" }), 200);
  assert.equal(await status({}, { Host: "[::1]:3010" }), 200);
  assert.equal(await status({}, { Origin: "https://example.com" }), 403);
  assert.equal(await status({}, { Host: "rebound.example.com" }), 403);
  assert.equal(await status({ MCP_ALLOWED_ORIGINS: "https://a.example, https://b.example" }, { Origin: "https://b.example" }), 200);
});

test("with a token, every request must carry it", async () => {
  const env = { MCP_AUTH_TOKEN: "correct" };
  assert.equal(await status(env, {}), 401);
  assert.equal(await status(env, { Authorization: "Bearer wrong" }), 401);
  assert.equal(await status(env, { Authorization: "Bearer correct" }), 200);
  assert.equal(await status(env, { Authorization: "Bearer correct", Host: "mcp.example.com" }), 200);
});
