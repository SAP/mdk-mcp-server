/**
 * Tests for CWE-59 and CWE-73: Symlink-following write vulnerability
 *
 * Problem: fs.writeFileSync() follows symlinks. An attacker can plant a symlink
 * at a fixed write path (headless.json, .service.metadata) pointing to a sensitive
 * external file (e.g., ~/.ssh/authorized_keys). When the tool writes to the symlink,
 * it overwrites the external target file.
 *
 * Solution: safeWriteFile() checks if the target is a symlink and validates that
 * it points within workspace boundaries before writing.
 */

import { test } from "node:test";
import assert from "node:assert";
import fs from "fs";
import path from "path";
import os from "os";
import { safeWriteFile } from "../../build/validation.js";

test("safeWriteFile - Symlink write protection (CWE-59, CWE-73)", async (t) => {
  let testDir;
  let workspaceRoot;
  let externalTarget;

  // Setup before each test
  async function setup() {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), "symlink-write-test-"));
    workspaceRoot = path.join(testDir, "workspace");
    fs.mkdirSync(workspaceRoot);

    // Create a sensitive external file outside workspace
    externalTarget = path.join(testDir, "external-sensitive-file.txt");
    fs.writeFileSync(externalTarget, "SENSITIVE DATA - DO NOT OVERWRITE", "utf-8");
  }

  // Cleanup after each test
  async function cleanup() {
    if (testDir && fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  }

  await t.test("Should reject writing to symlink pointing outside workspace (headless.json -> external file)", async () => {
    await setup();
    try {
      const symlinkPath = path.join(workspaceRoot, "headless.json");

      // Attacker plants a symlink at the fixed write path
      fs.symlinkSync(externalTarget, symlinkPath);

      // Attempt to write through safeWriteFile
      assert.throws(
        () => {
          safeWriteFile(
            symlinkPath,
            '{"template": "malicious"}',
            workspaceRoot
          );
        },
        /Security violation.*symlink.*outside workspace/i
      );

      // Verify external file was NOT overwritten
      const externalContent = fs.readFileSync(externalTarget, "utf-8");
      assert.strictEqual(externalContent, "SENSITIVE DATA - DO NOT OVERWRITE");
    } finally {
      await cleanup();
    }
  });

  await t.test("Should reject writing to symlink pointing to ~/.ssh/authorized_keys", async () => {
    await setup();
    try {
      const symlinkPath = path.join(workspaceRoot, ".service.metadata");
      const sshKeysPath = path.join(os.homedir(), ".ssh", "authorized_keys");

      // Skip test if SSH keys file doesn't exist
      if (!fs.existsSync(sshKeysPath)) {
        console.log("Skipping SSH keys test - file doesn't exist");
        return;
      }

      // Attacker plants symlink to SSH keys
      fs.symlinkSync(sshKeysPath, symlinkPath);

      // Attempt to write
      assert.throws(
        () => {
          safeWriteFile(
            symlinkPath,
            '{"destinations": []}',
            workspaceRoot
          );
        },
        /Security violation.*symlink.*outside workspace/i
      );
    } finally {
      await cleanup();
    }
  });

  await t.test("Should reject writing to symlink with path traversal (.. escaping workspace)", async () => {
    await setup();
    try {
      const symlinkPath = path.join(workspaceRoot, ".service.metadata");

      // Symlink uses .. to escape workspace
      // From workspace/ this goes to testDir/external-sensitive-file.txt
      fs.symlinkSync("../external-sensitive-file.txt", symlinkPath);

      assert.throws(
        () => {
          safeWriteFile(
            symlinkPath,
            '{"destinations": []}',
            workspaceRoot
          );
        },
        /Security violation.*symlink.*outside workspace/i
      );

      // Verify external file was NOT overwritten
      const externalContent = fs.readFileSync(externalTarget, "utf-8");
      assert.strictEqual(externalContent, "SENSITIVE DATA - DO NOT OVERWRITE");
    } finally {
      await cleanup();
    }
  });

  await t.test("Should reject writing to symlink pointing to parent directory file", async () => {
    await setup();
    try {
      const symlinkPath = path.join(workspaceRoot, "headless.json");
      const parentFile = path.join(testDir, "parent-file.txt");
      fs.writeFileSync(parentFile, "PARENT DATA", "utf-8");

      // Symlink points to parent directory (outside workspace)
      fs.symlinkSync(parentFile, symlinkPath);

      assert.throws(
        () => {
          safeWriteFile(
            symlinkPath,
            '{"template": "malicious"}',
            workspaceRoot
          );
        },
        /Security violation.*symlink.*outside workspace/i
      );

      // Verify parent file was NOT overwritten
      const parentContent = fs.readFileSync(parentFile, "utf-8");
      assert.strictEqual(parentContent, "PARENT DATA");
    } finally {
      await cleanup();
    }
  });

  await t.test("Should reject absolute symlink pointing outside workspace", async () => {
    await setup();
    try {
      const symlinkPath = path.join(workspaceRoot, ".service.metadata");
      const externalFile = path.join(testDir, "external.txt");
      fs.writeFileSync(externalFile, "EXTERNAL DATA", "utf-8");

      // Absolute symlink outside workspace
      fs.symlinkSync(externalFile, symlinkPath);

      assert.throws(
        () => {
          safeWriteFile(
            symlinkPath,
            '{"destinations": []}',
            workspaceRoot
          );
        },
        /Security violation.*symlink.*outside workspace/i
      );

      // Verify external file was NOT overwritten
      const externalContent = fs.readFileSync(externalFile, "utf-8");
      assert.strictEqual(externalContent, "EXTERNAL DATA");
    } finally {
      await cleanup();
    }
  });

  await t.test("Should allow writing to normal file (not a symlink)", async () => {
    await setup();
    try {
      const filePath = path.join(workspaceRoot, "headless.json");

      // Write to normal file
      safeWriteFile(filePath, '{"template": "crud"}', workspaceRoot);

      // Verify file was written
      const content = fs.readFileSync(filePath, "utf-8");
      assert.strictEqual(content, '{"template": "crud"}');
    } finally {
      await cleanup();
    }
  });

  await t.test("Should allow writing when file doesn't exist yet", async () => {
    await setup();
    try {
      const filePath = path.join(workspaceRoot, ".service.metadata");

      // Write to non-existent file
      safeWriteFile(filePath, '{"destinations": []}', workspaceRoot);

      // Verify file was created
      assert.strictEqual(fs.existsSync(filePath), true);
      const content = fs.readFileSync(filePath, "utf-8");
      assert.strictEqual(content, '{"destinations": []}');
    } finally {
      await cleanup();
    }
  });

  await t.test("Should allow overwriting existing normal file", async () => {
    await setup();
    try {
      const filePath = path.join(workspaceRoot, "headless.json");

      // Create initial file
      fs.writeFileSync(filePath, '{"template": "old"}', "utf-8");

      // Overwrite with safeWriteFile
      safeWriteFile(filePath, '{"template": "new"}', workspaceRoot);

      // Verify file was overwritten
      const content = fs.readFileSync(filePath, "utf-8");
      assert.strictEqual(content, '{"template": "new"}');
    } finally {
      await cleanup();
    }
  });

  await t.test("Should allow writing to symlink pointing WITHIN workspace (safe symlink)", async () => {
    await setup();
    try {
      const realFile = path.join(workspaceRoot, "real-config.json");
      const symlinkPath = path.join(workspaceRoot, "headless.json");

      // Create a safe symlink within workspace
      fs.symlinkSync(realFile, symlinkPath);

      // Should succeed - symlink is within workspace
      // The symlink is removed and replaced with a regular file
      safeWriteFile(symlinkPath, '{"template": "crud"}', workspaceRoot);

      // Verify file was written
      assert.strictEqual(fs.existsSync(symlinkPath), true);
      const content = fs.readFileSync(symlinkPath, "utf-8");
      assert.strictEqual(content, '{"template": "crud"}');

      // After safeWriteFile, the symlink is removed and replaced with a regular file
      const stats = fs.lstatSync(symlinkPath);
      assert.strictEqual(stats.isSymbolicLink(), false);

      // The original target file should NOT exist (wasn't created)
      assert.strictEqual(fs.existsSync(realFile), false);
    } finally {
      await cleanup();
    }
  });

  await t.test("Should handle symlink chain escaping workspace", async () => {
    await setup();
    try {
      const externalFile = path.join(testDir, "external.json");
      fs.writeFileSync(externalFile, "EXTERNAL", "utf-8");

      const symlink1 = path.join(workspaceRoot, "link1.json");
      const symlink2 = path.join(workspaceRoot, ".service.metadata");

      // Create chain: .service.metadata -> link1.json -> ../external.json (escapes)
      fs.symlinkSync(externalFile, symlink1);
      fs.symlinkSync(symlink1, symlink2);

      assert.throws(
        () => {
          safeWriteFile(symlink2, '{"malicious": true}', workspaceRoot);
        },
        /Security violation.*symlink.*outside workspace/i
      );

      // Verify external file was NOT overwritten
      const externalContent = fs.readFileSync(externalFile, "utf-8");
      assert.strictEqual(externalContent, "EXTERNAL");
    } finally {
      await cleanup();
    }
  });
});
