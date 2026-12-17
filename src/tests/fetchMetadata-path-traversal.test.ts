/**
 * Security tests for fetchMetadata path traversal vulnerability
 * CWE-22: Path Traversal
 * CWE-918: Server-Side Request Forgery (SSRF)
 */

import { test } from "node:test";
import assert from "node:assert";

test("fetchMetadata path traversal prevention", async t => {
  await t.test("should reject '..' sequences in pathSuffix", async () => {
    // We can't easily test the full fetchMetadata without mocking axios,
    // but we can test that the validation happens by checking the error
    const { MobileServicesClient } = await import(
      "../mobile-services-client.js"
    );

    const client = new MobileServicesClient(
      "https://example.com",
      "Bearer mock-token"
    );

    await assert.rejects(
      async () => {
        await client.fetchMetadata(
          "test.app",
          "https://api.example.com/odata",
          "/../admin"
        );
      },
      {
        message: /path traversal/i,
      },
      "Should reject path suffix containing '..'"
    );
  });

  await t.test(
    "should reject multiple level path traversal attempts",
    async () => {
      const { MobileServicesClient } = await import(
        "../mobile-services-client.js"
      );

      const client = new MobileServicesClient(
        "https://example.com",
        "Bearer mock-token"
      );

      await assert.rejects(
        async () => {
          await client.fetchMetadata(
            "test.app",
            "https://api.example.com/odata/v1",
            "/../../secret"
          );
        },
        {
          message: /path traversal/i,
        },
        "Should reject multiple '..' sequences"
      );
    }
  );

  await t.test("should reject '//' sequences in pathSuffix", async () => {
    const { MobileServicesClient } = await import(
      "../mobile-services-client.js"
    );

    const client = new MobileServicesClient(
      "https://example.com",
      "Bearer mock-token"
    );

    await assert.rejects(
      async () => {
        await client.fetchMetadata(
          "test.app",
          "https://api.example.com/odata",
          "//other-host.com/api"
        );
      },
      {
        message: /URL confusion/i,
      },
      "Should reject path suffix with '//'"
    );
  });

  await t.test("should reject invalid destination URLs", async () => {
    const { MobileServicesClient } = await import(
      "../mobile-services-client.js"
    );

    const client = new MobileServicesClient(
      "https://example.com",
      "Bearer mock-token"
    );

    await assert.rejects(
      async () => {
        await client.fetchMetadata("test.app", "not-a-valid-url", "/api");
      },
      {
        name: "TypeError",
        message: /Invalid URL/i,
      },
      "Should reject non-URL destination"
    );
  });
});

test("pathSuffix validation schema", async t => {
  const { ValidationSchemas } = await import("../validation.js");

  await t.test("should reject '..' in pathSuffix", () => {
    assert.throws(
      () => {
        ValidationSchemas.pathSuffix.parse("/../admin");
      },
      {
        message: /path traversal/i,
      },
      "Validation should reject '..' sequences"
    );
  });

  await t.test("should reject multiple '..' sequences", () => {
    assert.throws(
      () => {
        ValidationSchemas.pathSuffix.parse("/api/../../admin");
      },
      {
        message: /path traversal/i,
      },
      "Validation should reject multiple '..' sequences"
    );
  });

  await t.test("should reject '//' in pathSuffix", () => {
    assert.throws(
      () => {
        ValidationSchemas.pathSuffix.parse("//evil.com");
      },
      {
        message: /cannot contain '\/\/' sequences/i,
      },
      "Validation should reject '//'"
    );
  });

  await t.test("should allow valid paths", () => {
    const validPaths = ["/api/v1", "/services", "", "api/v1", "/v2.0"];

    for (const path of validPaths) {
      const result = ValidationSchemas.pathSuffix.parse(path);
      assert.strictEqual(
        result,
        path,
        `Path '${path}' should be accepted as valid`
      );
    }
  });

  await t.test("should reject paths over 500 characters", () => {
    const longPath = "/api/" + "x".repeat(500);

    assert.throws(
      () => {
        ValidationSchemas.pathSuffix.parse(longPath);
      },
      {
        message: /cannot exceed 500 characters/i,
      },
      "Validation should reject paths exceeding length limit"
    );
  });

  await t.test("should reject invalid characters", () => {
    const invalidPaths = [
      { path: "/api?query=1", char: "?" },
      { path: "/api#fragment", char: "#" },
      { path: "/api;param=1", char: ";" },
      { path: "/api<script>", char: "<>" },
    ];

    for (const { path, char } of invalidPaths) {
      assert.throws(
        () => {
          ValidationSchemas.pathSuffix.parse(path);
        },
        {
          message: /invalid characters/i,
        },
        `Path '${path}' with character '${char}' should be rejected`
      );
    }
  });

  await t.test("should allow dots in valid contexts", () => {
    // Dots are allowed in filenames like "v2.0" but not in ".." sequences
    const validPathsWithDots = ["/api/v2.0", "/services/api.svc", "/v1.0.0"];

    for (const path of validPathsWithDots) {
      const result = ValidationSchemas.pathSuffix.parse(path);
      assert.strictEqual(
        result,
        path,
        `Path '${path}' with dots should be accepted`
      );
    }
  });

  await t.test("should allow hyphens and underscores", () => {
    const validPaths = [
      "/api-v1",
      "/customer_data",
      "/my-service_v2.0",
      "/kebab-case-path",
      "/snake_case_path",
    ];

    for (const path of validPaths) {
      const result = ValidationSchemas.pathSuffix.parse(path);
      assert.strictEqual(
        result,
        path,
        `Path '${path}' should be accepted as valid`
      );
    }
  });
});

test("URL construction safety", async t => {
  await t.test("URL path normalization behavior", () => {
    // These tests verify URL class normalization behavior
    // which is what fetchMetadata relies on for security

    const baseUrl = new URL("https://api.example.com/odata");

    // Test 1: Normal path appending
    const url1 = new URL(baseUrl.toString());
    url1.pathname = url1.pathname.replace(/\/$/, "") + "/api/v1";
    assert.strictEqual(
      url1.pathname,
      "/odata/api/v1",
      "Normal paths should append correctly"
    );

    // Test 2: Verify '..' is normalized by URL class
    const url2 = new URL("https://api.example.com/odata/../admin");
    assert.strictEqual(
      url2.pathname,
      "/admin",
      "URL class normalizes '..' by design - this is why we reject it in input"
    );

    // Test 3: Multiple '..' sequences
    const url3 = new URL("https://api.example.com/odata/api/../../admin");
    assert.strictEqual(
      url3.pathname,
      "/admin",
      "Multiple '..' sequences traverse up - this is why we reject them"
    );
  });

  await t.test("origin containment check concept", () => {
    // These tests verify the origin containment logic

    const baseUrl = new URL("https://api.example.com/odata");
    const attackUrl = new URL("https://evil.com/data");

    assert.notStrictEqual(
      baseUrl.origin,
      attackUrl.origin,
      "Different origins should not match"
    );
    assert.strictEqual(
      baseUrl.origin,
      "https://api.example.com",
      "Origin includes protocol + host + port"
    );
  });

  await t.test("path containment check concept", () => {
    // Test the path containment logic used in fetchMetadata

    const originalPath = "/odata/v1";

    // Valid: within boundary
    const validFinalPath = "/odata/v1/api";
    assert.ok(
      validFinalPath.startsWith(originalPath),
      "Valid path should start with original path"
    );

    // Invalid: escaped boundary
    const invalidFinalPath = "/admin";
    assert.ok(
      !invalidFinalPath.startsWith(originalPath),
      "Escaped path should NOT start with original path"
    );

    // Edge case: same level but different directory
    const edgeCasePath = "/odata_backup";
    assert.ok(
      !edgeCasePath.startsWith(originalPath),
      "Similar but different path should not match"
    );
  });
});
