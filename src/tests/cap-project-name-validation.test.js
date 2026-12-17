/**
 * Security tests for CAP project name validation
 * CWE-22: Path Traversal
 * CWE-73: External Control of File Name or Path
 */

import { test } from "node:test";
import assert from "node:assert";
import fs from "fs";
import path from "path";
import os from "os";
import { getCapMdkConfig } from "../../build/cap-utils.js";

test("CAP project name validation", async t => {
  // Create temporary CAP project directory
  const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "cap-test-"));

  try {
    await t.test("should reject path traversal in project name", async () => {
      // Create a minimal CAP project structure
      const capProjectDir = path.join(testDir, "cap-project");
      fs.mkdirSync(capProjectDir);

      // Create package.json with path traversal in name
      const packageJson = {
        name: "../../escape",
        version: "1.0.0",
      };
      fs.writeFileSync(
        path.join(capProjectDir, "package.json"),
        JSON.stringify(packageJson)
      );

      // Create .cdsrc.json to mark as CAP project
      fs.writeFileSync(
        path.join(capProjectDir, ".cdsrc.json"),
        JSON.stringify({})
      );

      await assert.rejects(
        async () => {
          await getCapMdkConfig(capProjectDir);
        },
        {
          message: /path traversal|dangerous characters/i,
        },
        "Should reject project names with .."
      );

      // Cleanup
      fs.unlinkSync(path.join(capProjectDir, "package.json"));
      fs.unlinkSync(path.join(capProjectDir, ".cdsrc.json"));
      fs.rmdirSync(capProjectDir);
    });

    await t.test("should reject forward slash in project name", async () => {
      const capProjectDir = path.join(testDir, "cap-project2");
      fs.mkdirSync(capProjectDir);

      const packageJson = {
        name: "my/project",
        version: "1.0.0",
      };
      fs.writeFileSync(
        path.join(capProjectDir, "package.json"),
        JSON.stringify(packageJson)
      );

      fs.writeFileSync(
        path.join(capProjectDir, ".cdsrc.json"),
        JSON.stringify({})
      );

      await assert.rejects(
        async () => {
          await getCapMdkConfig(capProjectDir);
        },
        {
          message: /dangerous characters/i,
        },
        "Should reject project names with /"
      );

      fs.unlinkSync(path.join(capProjectDir, "package.json"));
      fs.unlinkSync(path.join(capProjectDir, ".cdsrc.json"));
      fs.rmdirSync(capProjectDir);
    });

    await t.test("should reject backslash in project name", async () => {
      const capProjectDir = path.join(testDir, "cap-project3");
      fs.mkdirSync(capProjectDir);

      const packageJson = {
        name: "my\\project",
        version: "1.0.0",
      };
      fs.writeFileSync(
        path.join(capProjectDir, "package.json"),
        JSON.stringify(packageJson)
      );

      fs.writeFileSync(
        path.join(capProjectDir, ".cdsrc.json"),
        JSON.stringify({})
      );

      await assert.rejects(
        async () => {
          await getCapMdkConfig(capProjectDir);
        },
        {
          message: /dangerous characters/i,
        },
        "Should reject project names with \\"
      );

      fs.unlinkSync(path.join(capProjectDir, "package.json"));
      fs.unlinkSync(path.join(capProjectDir, ".cdsrc.json"));
      fs.rmdirSync(capProjectDir);
    });

    await t.test("should reject dot in project name", async () => {
      const capProjectDir = path.join(testDir, "cap-project4");
      fs.mkdirSync(capProjectDir);

      const packageJson = {
        name: "my.project",
        version: "1.0.0",
      };
      fs.writeFileSync(
        path.join(capProjectDir, "package.json"),
        JSON.stringify(packageJson)
      );

      fs.writeFileSync(
        path.join(capProjectDir, ".cdsrc.json"),
        JSON.stringify({})
      );

      await assert.rejects(
        async () => {
          await getCapMdkConfig(capProjectDir);
        },
        {
          message: /dangerous characters/i,
        },
        "Should reject project names with ."
      );

      fs.unlinkSync(path.join(capProjectDir, "package.json"));
      fs.unlinkSync(path.join(capProjectDir, ".cdsrc.json"));
      fs.rmdirSync(capProjectDir);
    });

    await t.test(
      "should reject names with other dangerous characters",
      async () => {
        const dangerousNames = [
          "my:project",
          "my*project",
          'my"project',
          "my<project",
          "my>project",
          "my|project",
          "my?project",
        ];

        for (const name of dangerousNames) {
          const capProjectDir = path.join(testDir, `cap-${Date.now()}`);
          fs.mkdirSync(capProjectDir);

          const packageJson = {
            name: name,
            version: "1.0.0",
          };
          fs.writeFileSync(
            path.join(capProjectDir, "package.json"),
            JSON.stringify(packageJson)
          );

          fs.writeFileSync(
            path.join(capProjectDir, ".cdsrc.json"),
            JSON.stringify({})
          );

          await assert.rejects(
            async () => {
              await getCapMdkConfig(capProjectDir);
            },
            {
              message: /dangerous characters/i,
            },
            `Should reject project name: ${name}`
          );

          fs.unlinkSync(path.join(capProjectDir, "package.json"));
          fs.unlinkSync(path.join(capProjectDir, ".cdsrc.json"));
          fs.rmdirSync(capProjectDir);
        }
      }
    );

    await t.test("should reject very long project names", async () => {
      const capProjectDir = path.join(testDir, "cap-long");
      fs.mkdirSync(capProjectDir);

      const packageJson = {
        name: "a".repeat(300),
        version: "1.0.0",
      };
      fs.writeFileSync(
        path.join(capProjectDir, "package.json"),
        JSON.stringify(packageJson)
      );

      fs.writeFileSync(
        path.join(capProjectDir, ".cdsrc.json"),
        JSON.stringify({})
      );

      await assert.rejects(
        async () => {
          await getCapMdkConfig(capProjectDir);
        },
        {
          message: /exceeds 200 characters/i,
        },
        "Should reject project names over 200 characters"
      );

      fs.unlinkSync(path.join(capProjectDir, "package.json"));
      fs.unlinkSync(path.join(capProjectDir, ".cdsrc.json"));
      fs.rmdirSync(capProjectDir);
    });

    await t.test("should allow valid project names", async () => {
      const validNames = [
        "my-project",
        "myproject",
        "my_project",
        "my-cool-project",
        "project123",
        "123project",
      ];

      for (const name of validNames) {
        const capProjectDir = path.join(testDir, `cap-valid-${Date.now()}`);
        fs.mkdirSync(capProjectDir);
        fs.mkdirSync(path.join(capProjectDir, "app")); // Required for the check

        const packageJson = {
          name: name,
          version: "1.0.0",
        };
        fs.writeFileSync(
          path.join(capProjectDir, "package.json"),
          JSON.stringify(packageJson)
        );

        fs.writeFileSync(
          path.join(capProjectDir, ".cdsrc.json"),
          JSON.stringify({})
        );

        // Should not throw
        const config = await getCapMdkConfig(capProjectDir);

        assert.ok(config.isCapProject, `${name} should be recognized as CAP`);
        assert.ok(
          config.mdkProjectPath.includes(name.replace(/-/g, "_")),
          `MDK path should include normalized name for ${name}`
        );

        // Verify the path is within the project
        const resolvedProject = path.resolve(capProjectDir);
        const resolvedMdk = path.resolve(config.mdkProjectPath);
        assert.ok(
          resolvedMdk.startsWith(resolvedProject),
          `MDK path should be within project for ${name}`
        );

        fs.unlinkSync(path.join(capProjectDir, "package.json"));
        fs.unlinkSync(path.join(capProjectDir, ".cdsrc.json"));
        fs.rmdirSync(path.join(capProjectDir, "app"));
        fs.rmdirSync(capProjectDir);
      }
    });
  } finally {
    // Cleanup test directory recursively
    if (fs.existsSync(testDir)) {
      fs.rmSync(testDir, { recursive: true, force: true });
    }
  }
});
