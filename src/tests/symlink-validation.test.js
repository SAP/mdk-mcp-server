/**
 * Security tests for symlink-based path traversal vulnerability
 * CWE-59: Improper Link Resolution Before File Access
 * CWE-22: Path Traversal
 */

import { test } from "node:test";
import assert from "node:assert";
import fs from "fs";
import path from "path";
import os from "os";
import { validateFileIsNotDangerousSymlink } from "../../build/validation.js";

test("symlink validation", async t => {
  // Create temporary test directory
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "symlink-test-"));

  try {
    await t.test("should allow reading regular files", () => {
    const testFile = path.join(testDir, "test.txt");
    fs.writeFileSync(testFile, "test content");

    const safePath = validateFileIsNotDangerousSymlink(testFile, testDir);
    assert.strictEqual(safePath, path.resolve(testFile));

    // Cleanup
    fs.unlinkSync(testFile);
  });

  await t.test("should allow symlinks pointing within workspace", () => {
    // Create a file and a symlink to it within the same workspace
    const targetFile = path.join(testDir, "target.txt");
    const symlinkFile = path.join(testDir, "link.txt");

    fs.writeFileSync(targetFile, "target content");
    fs.symlinkSync(targetFile, symlinkFile);

    // Should be allowed - symlink points within workspace
    const safePath = validateFileIsNotDangerousSymlink(
      symlinkFile,
      testDir
    );

    // Use realpath for comparison
    const realTestDir = fs.realpathSync(testDir);
    const realSafePath = fs.realpathSync(safePath);

    assert.ok(
      realSafePath.startsWith(realTestDir),
      `Expected ${realSafePath} to start with ${realTestDir}`
    );

    // Cleanup
    fs.unlinkSync(symlinkFile);
    fs.unlinkSync(targetFile);
  });

  await t.test(
    "should reject symlinks pointing outside workspace",
    () => {
      // Create a symlink pointing to /etc/passwd (outside workspace)
      const symlinkFile = path.join(testDir, "malicious-link.txt");

      // Try to point to a file outside the workspace
      const outsideFile = "/etc/passwd";
      if (fs.existsSync(outsideFile)) {
        fs.symlinkSync(outsideFile, symlinkFile);

        assert.throws(
          () => {
            validateFileIsNotDangerousSymlink(symlinkFile, testDir);
          },
          {
            message: /Security violation.*outside workspace/i,
          }
        );

        // Cleanup
        fs.unlinkSync(symlinkFile);
      }
    }
  );

  await t.test(
    "should reject symlinks to sensitive files (SSH keys)",
    () => {
      const sshKeyPath = path.join(os.homedir(), ".ssh", "id_rsa");
      const symlinkFile = path.join(testDir, "ssh-key-link");

      if (fs.existsSync(sshKeyPath)) {
        fs.symlinkSync(sshKeyPath, symlinkFile);

        assert.throws(
          () => {
            validateFileIsNotDangerousSymlink(symlinkFile, testDir);
          },
          {
            message: /Security violation.*outside workspace/i,
          }
        );

        // Cleanup
        fs.unlinkSync(symlinkFile);
      }
    }
  );

  await t.test("should reject broken symlinks", () => {
    const symlinkFile = path.join(testDir, "broken-link.txt");
    const nonExistentTarget = path.join(testDir, "does-not-exist.txt");

    fs.symlinkSync(nonExistentTarget, symlinkFile);

    assert.throws(
      () => {
        validateFileIsNotDangerousSymlink(symlinkFile, testDir);
      },
      {
        message: /target does not exist/i,
      }
    );

    // Cleanup
    fs.unlinkSync(symlinkFile);
  });

  await t.test(
    "should handle relative symlinks within workspace",
    () => {
      // Create subdirectory
      const subdir = path.join(testDir, "subdir");
      fs.mkdirSync(subdir);

      const targetFile = path.join(subdir, "target.txt");
      const symlinkFile = path.join(subdir, "link.txt");

      fs.writeFileSync(targetFile, "content");
      // Create relative symlink (./target.txt)
      fs.symlinkSync("./target.txt", symlinkFile);

      const safePath = validateFileIsNotDangerousSymlink(
        symlinkFile,
        testDir
      );

      // Use realpath for comparison to handle /var -> /private/var on macOS
      const realTestDir = fs.realpathSync(testDir);
      const realSafePath = fs.realpathSync(safePath);

      assert.ok(
        realSafePath.startsWith(realTestDir),
        `Expected ${realSafePath} to start with ${realTestDir}`
      );

      // Cleanup
      fs.unlinkSync(symlinkFile);
      fs.unlinkSync(targetFile);
      fs.rmdirSync(subdir);
    }
  );

  await t.test(
    "should reject relative symlinks escaping workspace",
    () => {
      const symlinkFile = path.join(testDir, "escape-link.txt");

      // Try to create symlink that goes up and outside
      // This would escape the workspace if not validated
      fs.symlinkSync("../../etc/passwd", symlinkFile);

      assert.throws(
        () => {
          validateFileIsNotDangerousSymlink(symlinkFile, testDir);
        },
        {
          message: /target does not exist|outside workspace/i,
        }
      );

      // Cleanup
      fs.unlinkSync(symlinkFile);
    }
  );

  await t.test("should reject non-existent files", () => {
    const nonExistent = path.join(testDir, "does-not-exist.txt");

    assert.throws(
      () => {
        validateFileIsNotDangerousSymlink(nonExistent, testDir);
      },
      {
        message: /does not exist/i,
      }
    );
  });

  } finally {
    // Cleanup test directory recursively
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  }
});

test("i18n symlink attack prevention", async t => {
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "i18n-attack-"));
  const i18nDir = path.join(testDir, "i18n");
  fs.mkdirSync(i18nDir);

  try {
    await t.test(
    "should prevent reading /etc/passwd via i18n symlink",
    () => {
      const i18nFile = path.join(i18nDir, "i18n.properties");

      if (fs.existsSync("/etc/passwd")) {
        // Attack: Create symlink to /etc/passwd
        fs.symlinkSync("/etc/passwd", i18nFile);

        // Validation should block this
        assert.throws(
          () => {
            validateFileIsNotDangerousSymlink(i18nFile, testDir);
          },
          {
            message: /Security violation.*outside workspace/i,
          }
        );

        fs.unlinkSync(i18nFile);
      }
    }
  );

  await t.test(
    "should prevent reading SSH keys via i18n symlink",
    () => {
      const i18nFile = path.join(i18nDir, "i18n.properties");
      const sshKeyPath = path.join(os.homedir(), ".ssh", "id_rsa");

      if (fs.existsSync(sshKeyPath)) {
        // Attack: Create symlink to SSH private key
        fs.symlinkSync(sshKeyPath, i18nFile);

        // Validation should block this
        assert.throws(
          () => {
            validateFileIsNotDangerousSymlink(i18nFile, testDir);
          },
          {
            message: /Security violation.*outside workspace/i,
          }
        );

        fs.unlinkSync(i18nFile);
      }
    }
  );

  await t.test(
    "should allow legitimate i18n.properties files",
    () => {
      const i18nFile = path.join(i18nDir, "i18n.properties");

      // Legitimate use: Real i18n file
      fs.writeFileSync(
        i18nFile,
        "greeting=Hello\nfarewell=Goodbye\n"
      );

      const safePath = validateFileIsNotDangerousSymlink(
        i18nFile,
        testDir
      );
      assert.strictEqual(safePath, path.resolve(i18nFile));

      const content = fs.readFileSync(safePath, "utf-8");
      assert.ok(content.includes("greeting=Hello"));

      fs.unlinkSync(i18nFile);
    }
  );

  } finally {
    // Cleanup recursively
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  }
});
