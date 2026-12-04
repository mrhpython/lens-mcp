"use strict";

// Drift checks (2026-12-04): the server's own claims must match what it does.
// - the User-Agent version must match package.json;
// - the startup log's tool count must match the tools actually registered;
// - validate_content must describe the V23 advice rule, not the old Rights halt;
// - a missing lens-kit CLI must not point at a public install that no longer exists.
// All offline: a loopback HTTP fixture and a missing binary, no network.

const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const test = require("node:test");

const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

const PKG_VERSION = require("../package.json").version;

async function startApi(t, onRequest) {
    const api = http.createServer((req, res) => {
        onRequest(req);
        req.resume();
        req.on("end", () => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({ status: "ok", version: "fixture" }));
        });
    });
    await new Promise((resolve) => api.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => api.close(resolve)));
    return `http://127.0.0.1:${api.address().port}`;
}

async function connect(t, env) {
    const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve(__dirname, "..", "mcp-server.cjs")],
        cwd: path.resolve(__dirname, ".."),
        env,
        stderr: "pipe"
    });
    let stderr = "";
    transport.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    const client = new Client({ name: "drift-test", version: "1" });
    await client.connect(transport);
    t.after(() => transport.close());
    return { client, getStderr: () => stderr };
}

async function waitFor(fn, ms = 3000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
        if (fn()) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return fn();
}

test("User-Agent carries the package.json version", async (t) => {
    let userAgent;
    const base = await startApi(t, (req) => { userAgent = req.headers["user-agent"]; });
    const { client } = await connect(t, { SOULFIELD_API_BASE: base });
    const res = await client.callTool({ name: "lens_health", arguments: {} });
    assert.equal(res.isError, undefined);
    assert.equal(userAgent, `soulfield-lens-mcp/${PKG_VERSION}`);
});

test("startup log states the number of tools actually registered", async (t) => {
    const { client, getStderr } = await connect(t, { SOULFIELD_API_BASE: "http://127.0.0.1:9" });
    const tools = await client.listTools();
    await waitFor(() => /tools available/.test(getStderr()));
    const match = getStderr().match(/\((\d+) tools available\)/);
    assert.ok(match, `no tool count in stderr: ${getStderr()}`);
    assert.equal(Number(match[1]), tools.tools.length);
    assert.equal(Number(match[1]), 12);
});

test("validate_content describes V23 advice, not the old Rights halt", async (t) => {
    const { client } = await connect(t, { SOULFIELD_API_BASE: "http://127.0.0.1:9" });
    const tools = await client.listTools();
    const tool = tools.tools.find((x) => x.name === "validate_content");
    assert.ok(tool);
    const d = tool.description;
    assert.equal(/Rights runs first and halts the run/.test(d), false, "old pre-V23 halt wording");
    assert.match(d, /advi(c|s)/i, "must say lens findings are advice");
    assert.match(d, /Rights/, "must say Rights is included");
    assert.match(d, /PII pre-pass/i, "must name the PII pre-pass stop");
    assert.match(d, /UNKNOWN/, "must say unavailable stages give UNKNOWN");
});

test("a missing lens-kit CLI gives no dead public install hint", async (t) => {
    const { client } = await connect(t, {
        SOULFIELD_API_BASE: "http://127.0.0.1:9",
        LENS_KIT_BIN: path.join(__dirname, "no-such-dir", "lens-kit")
    });
    const res = await client.callTool({ name: "lens_catches_stats", arguments: { cwd: __dirname } });
    assert.equal(res.isError, true);
    const msg = JSON.parse(res.content[0].text).error;
    assert.equal(/pip install lens_kit/.test(msg), false, "dead pip install hint");
    assert.equal(/github\.com\/mrhpython\/lens-kit/.test(msg), false, "dead public repo link");
    assert.match(msg, /private/);
    assert.match(msg, /LENS_KIT_BIN/);
    assert.match(msg, /UNKNOWN/);
});
