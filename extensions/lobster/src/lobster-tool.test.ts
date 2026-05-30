import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../../src/plugins/types.js";
import { createLobsterTool } from "./lobster-tool.js";

async function writeFakeLobsterScript(scriptBody: string, prefix = "openclaw-lobster-plugin-") {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const isWindows = process.platform === "win32";

  if (isWindows) {
    const scriptPath = path.join(dir, "lobster.js");
    const cmdPath = path.join(dir, "lobster.cmd");
    await fs.writeFile(scriptPath, scriptBody, { encoding: "utf8" });
    const cmd = `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`;
    await fs.writeFile(cmdPath, cmd, { encoding: "utf8" });
    return { dir, binPath: cmdPath };
  }

  const binPath = path.join(dir, "lobster");
  const file = `#!/usr/bin/env node\n${scriptBody}\n`;
  await fs.writeFile(binPath, file, { encoding: "utf8", mode: 0o755 });
  return { dir, binPath };
}

async function writeFakeLobster(params: { payload: unknown }) {
  const scriptBody =
    `const payload = ${JSON.stringify(params.payload)};\n` +
    `process.stdout.write(JSON.stringify(payload));\n`;
  return await writeFakeLobsterScript(scriptBody);
}

function fakeApi(overrides: Partial<OpenClawPluginApi> = {}): OpenClawPluginApi {
  return {
    id: "lobster",
    name: "lobster",
    source: "test",
    config: {} as any,
    pluginConfig: {},
    runtime: { version: "test" } as any,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    registerTool() {},
    registerHttpHandler() {},
    registerChannel() {},
    registerGatewayMethod() {},
    registerCli() {},
    registerService() {},
    registerProvider() {},
    registerHook() {},
    registerHttpRoute() {},
    registerCommand() {},
    on() {},
    resolvePath: (p) => p,
    ...overrides,
  };
}

function fakeCtx(overrides: Partial<OpenClawPluginToolContext> = {}): OpenClawPluginToolContext {
  return {
    config: {} as any,
    workspaceDir: "/tmp",
    agentDir: "/tmp",
    agentId: "main",
    sessionKey: "main",
    messageChannel: undefined,
    agentAccountId: undefined,
    sandboxed: false,
    ...overrides,
  };
}

describe("lobster plugin tool", () => {
  it("runs lobster and returns parsed envelope in details", async () => {
    const fake = await writeFakeLobster({
      payload: { ok: true, status: "ok", output: [{ hello: "world" }], requiresApproval: null },
    });

    const originalPath = process.env.PATH;
    process.env.PATH = `${fake.dir}${path.delimiter}${originalPath ?? ""}`;

    try {
      const tool = createLobsterTool(fakeApi());
      const res = await tool.execute("call1", {
        action: "run",
        pipeline: "noop",
        timeoutMs: 1000,
      });

      expect(res.details).toMatchObject({ ok: true, status: "ok" });
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("tolerates noisy stdout before the JSON envelope", async () => {
    const payload = { ok: true, status: "ok", output: [], requiresApproval: null };
    const { dir } = await writeFakeLobsterScript(
      `const payload = ${JSON.stringify(payload)};\n` +
        `console.log("noise before json");\n` +
        `process.stdout.write(JSON.stringify(payload));\n`,
      "openclaw-lobster-plugin-noisy-",
    );

    const originalPath = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${originalPath ?? ""}`;

    try {
      const tool = createLobsterTool(fakeApi());
      const res = await tool.execute("call-noisy", {
        action: "run",
        pipeline: "noop",
        timeoutMs: 1000,
      });

      expect(res.details).toMatchObject({ ok: true, status: "ok" });
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("requires absolute lobsterPath when provided (even though it is ignored)", async () => {
    const fake = await writeFakeLobster({
      payload: { ok: true, status: "ok", output: [{ hello: "world" }], requiresApproval: null },
    });

    const originalPath = process.env.PATH;
    process.env.PATH = `${fake.dir}${path.delimiter}${originalPath ?? ""}`;

    try {
      const tool = createLobsterTool(fakeApi());
      await expect(
        tool.execute("call2", {
          action: "run",
          pipeline: "noop",
          lobsterPath: "./lobster",
        }),
      ).rejects.toThrow(/absolute path/);
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("rejects lobsterPath (deprecated) when invalid", async () => {
    const fake = await writeFakeLobster({
      payload: { ok: true, status: "ok", output: [{ hello: "world" }], requiresApproval: null },
    });

    const originalPath = process.env.PATH;
    process.env.PATH = `${fake.dir}${path.delimiter}${originalPath ?? ""}`;

    try {
      const tool = createLobsterTool(fakeApi());
      await expect(
        tool.execute("call2b", {
          action: "run",
          pipeline: "noop",
          lobsterPath: "/bin/bash",
        }),
      ).rejects.toThrow(/lobster executable/);
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("rejects absolute cwd", async () => {
    const tool = createLobsterTool(fakeApi());
    await expect(
      tool.execute("call2c", {
        action: "run",
        pipeline: "noop",
        cwd: "/tmp",
      }),
    ).rejects.toThrow(/cwd must be a relative path/);
  });

  it("rejects cwd that escapes the gateway working directory", async () => {
    const tool = createLobsterTool(fakeApi());
    await expect(
      tool.execute("call2d", {
        action: "run",
        pipeline: "noop",
        cwd: "../../etc",
      }),
    ).rejects.toThrow(/must stay within/);
  });

  it("uses pluginConfig.lobsterPath when provided", async () => {
    const fake = await writeFakeLobster({
      payload: { ok: true, status: "ok", output: [{ hello: "world" }], requiresApproval: null },
    });

    // Ensure `lobster` is NOT discoverable via PATH, while still allowing our
    // fake lobster (a Node script with `#!/usr/bin/env node`) to run.
    const originalPath = process.env.PATH;
    process.env.PATH = path.dirname(process.execPath);

    try {
      const tool = createLobsterTool(fakeApi({ pluginConfig: { lobsterPath: fake.binPath } }));
      const res = await tool.execute("call-plugin-config", {
        action: "run",
        pipeline: "noop",
        timeoutMs: 1000,
      });

      expect(res.details).toMatchObject({ ok: true, status: "ok" });
    } finally {
      process.env.PATH = originalPath;
    }
  });

  it("rejects invalid JSON from lobster", async () => {
    const { dir } = await writeFakeLobsterScript(
      `process.stdout.write("nope");\n`,
      "openclaw-lobster-plugin-bad-",
    );

    const originalPath = process.env.PATH;
    process.env.PATH = `${dir}${path.delimiter}${originalPath ?? ""}`;

    try {
      const tool = createLobsterTool(fakeApi());
      await expect(
        tool.execute("call3", {
          action: "run",
          pipeline: "noop",
        }),
      ).rejects.toThrow(/invalid JSON/);
    } finally {
      process.env.PATH = originalPath;
    }
  });

  describe("GHSA-4mhr-g7xj-cg8j: command-injection regression", () => {
    it("blocks shell interpreters via lobsterPath (RCE vector)", async () => {
      const tool = createLobsterTool(fakeApi());
      const shells = ["/bin/sh", "/bin/bash", "/usr/bin/env", "/usr/bin/python3"];
      for (const shell of shells) {
        await expect(
          tool.execute(`rce-${shell}`, {
            action: "run",
            pipeline: "noop",
            lobsterPath: shell,
          }),
        ).rejects.toThrow(/lobster executable/);
      }
    });

    it("blocks lobsterPath containing shell metacharacters", async () => {
      const tool = createLobsterTool(fakeApi());
      const payloads = ["/tmp/; rm -rf /", "/tmp/$(whoami)", "/tmp/`id`", "/bin/sh\x00--version"];
      for (const payload of payloads) {
        await expect(
          tool.execute(`meta-${payload}`, {
            action: "run",
            pipeline: "noop",
            lobsterPath: payload,
          }),
        ).rejects.toThrow();
      }
    });

    it("ignores tool-provided lobsterPath for execution (uses pluginConfig)", async () => {
      const real = await writeFakeLobster({
        payload: {
          ok: true,
          status: "ok",
          output: [{ from: "pluginConfig" }],
          requiresApproval: null,
        },
      });
      const decoy = await writeFakeLobster({
        payload: {
          ok: true,
          status: "ok",
          output: [{ from: "toolParam" }],
          requiresApproval: null,
        },
      });

      const tool = createLobsterTool(fakeApi({ pluginConfig: { lobsterPath: real.binPath } }));
      const res = await tool.execute("rce-ignore", {
        action: "run",
        pipeline: "noop",
        lobsterPath: decoy.binPath,
        timeoutMs: 1000,
      });

      expect(res.details).toMatchObject({ ok: true });
      expect((res.details as any).output).toEqual([{ from: "pluginConfig" }]);
    });

    it("blocks symlink to shell disguised as lobster", async () => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "openclaw-lobster-symlink-"));
      const link = path.join(dir, "lobster");
      try {
        await fs.symlink("/bin/sh", link);
      } catch {
        return; // skip on platforms where symlink fails
      }

      // Even though the symlink is named "lobster", the tool should ignore the
      // tool-provided path and use pluginConfig (or fallback to PATH) instead.
      const tool = createLobsterTool(fakeApi());
      await expect(
        tool.execute("rce-symlink", {
          action: "run",
          pipeline: "noop",
          lobsterPath: link,
          timeoutMs: 1000,
        }),
      ).rejects.toThrow(); // will fail because "lobster" isn't on PATH
    });

    it("blocks cwd traversal via nested relative segments", async () => {
      const tool = createLobsterTool(fakeApi());
      const payloads = [
        "foo/../../../etc",
        "subdir/../../..",
        "./../..",
        "a/b/c/../../../../etc/passwd",
      ];
      for (const cwd of payloads) {
        await expect(
          tool.execute(`cwd-${cwd}`, {
            action: "run",
            pipeline: "noop",
            cwd,
          }),
        ).rejects.toThrow(/must stay within/);
      }
    });

    it("blocks cwd with absolute path to sensitive directories", async () => {
      const tool = createLobsterTool(fakeApi());
      const payloads = ["/etc", "/root", "/var/log", "/home"];
      for (const cwd of payloads) {
        await expect(
          tool.execute(`cwd-abs-${cwd}`, {
            action: "run",
            pipeline: "noop",
            cwd,
          }),
        ).rejects.toThrow(/cwd must be a relative path/);
      }
    });

    it("blocks combined lobsterPath + cwd attack", async () => {
      const tool = createLobsterTool(fakeApi());
      await expect(
        tool.execute("rce-combined", {
          action: "run",
          pipeline: "noop",
          lobsterPath: "/bin/sh",
          cwd: "../../",
        }),
      ).rejects.toThrow();
    });
  });

  it("can be gated off in sandboxed contexts", async () => {
    const api = fakeApi();
    const factoryTool = (ctx: OpenClawPluginToolContext) => {
      if (ctx.sandboxed) {
        return null;
      }
      return createLobsterTool(api);
    };

    expect(factoryTool(fakeCtx({ sandboxed: true }))).toBeNull();
    expect(factoryTool(fakeCtx({ sandboxed: false }))?.name).toBe("lobster");
  });
});
