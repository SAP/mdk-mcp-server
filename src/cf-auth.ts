import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execSync } from "child_process";

/**
 * Security: Resolve cf binary to a trusted absolute path
 * Only accepts cf binaries from system directories to prevent PATH injection
 *
 * CWE-426: Untrusted Search Path
 * CWE-427: Uncontrolled Search Path Element
 * CWE-78: OS Command Injection
 *
 * Fix: Never use "which" or "command -v" as they can be hijacked via PATH.
 * Only search predefined trusted directories directly.
 */
function resolveCFBinary(): string {
  const binaryName = process.platform === "win32" ? "cf.exe" : "cf";

  // Trusted system directories where cf should be installed
  // Order matters: check most specific/secure locations first
  const trustedDirs = [
    "/usr/local/bin",
    "/usr/bin",
    "/opt/homebrew/bin",              // macOS Homebrew on Apple Silicon
    "/opt/local/bin",                 // macOS MacPorts
    "/home/linuxbrew/.linuxbrew/bin", // Linux Homebrew
    "/snap/bin",                      // Linux Snap
  ];

  // On Windows, check common installation paths
  if (process.platform === "win32") {
    trustedDirs.push(
      "C:\\Program Files\\Cloud Foundry",
      "C:\\Program Files (x86)\\Cloud Foundry"
    );
  }

  // Search trusted directories directly (never use PATH)
  for (const dir of trustedDirs) {
    const candidatePath = path.join(dir, binaryName);

    try {
      if (fs.existsSync(candidatePath)) {
        const stats = fs.statSync(candidatePath);

        // Verify it's a regular file, not a directory
        if (stats.isFile()) {
          // On Unix, verify executable permissions
          if (process.platform !== "win32" && (stats.mode & 0o111) === 0) {
            continue; // Not executable
          }

          // Resolve symlinks to get canonical path
          const canonicalPath = fs.realpathSync(candidatePath);

          // Security: Verify canonical path is still in a trusted directory
          // (prevents symlink to attacker-controlled location)
          const isStillTrusted = trustedDirs.some(td =>
            canonicalPath.startsWith(td + path.sep) ||
            canonicalPath === path.join(td, binaryName)
          );

          if (isStillTrusted) {
            console.log(`[Security] Using validated CF CLI: ${canonicalPath}`);
            return canonicalPath;
          }

          console.warn(
            `[Security] CF binary at ${candidatePath} resolves to untrusted: ${canonicalPath}`
          );
        }
      }
    } catch (error) {
      // Permission denied or other error - skip this directory
      continue;
    }
  }

  // CF CLI not found in any trusted location
  throw new Error(
    "CF CLI not found in trusted system directories.\n" +
    "Please install CF CLI:\n" +
    "  - macOS: brew install cloudfoundry/tap/cf-cli@8\n" +
    "  - Linux: Use your package manager or download from https://github.com/cloudfoundry/cli/releases\n" +
    "  - Windows: Download from https://github.com/cloudfoundry/cli/releases\n" +
    `Searched directories: ${trustedDirs.join(", ")}`
  );
}

// Cache the resolved cf binary path to avoid repeated resolution
let cachedCFBinary: string | null = null;

function getCFBinary(): string {
  if (!cachedCFBinary) {
    cachedCFBinary = resolveCFBinary();
  }
  return cachedCFBinary;
}

/**
 * Cloud Foundry configuration structure from ~/.cf/config.json
 */
export interface CFConfig {
  AccessToken: string;
  RefreshToken: string;
  Target: string;
  OrganizationFields: {
    GUID: string;
    Name: string;
  };
  SpaceFields: {
    GUID: string;
    Name: string;
  };
}

/**
 * Get CF token from ~/.cf/config.json
 * @returns CF access token (includes "bearer " prefix) or null if not found
 */
export function getCFToken(): string | null {
  try {
    const config = getCFConfig();
    return config?.AccessToken || null;
  } catch {
    return null;
  }
}

/**
 * Get complete CF configuration
 * @returns CF config object or null if not found/invalid
 */
export function getCFConfig(): CFConfig | null {
  try {
    const cfConfigPath = path.join(os.homedir(), ".cf", "config.json");

    if (!fs.existsSync(cfConfigPath)) {
      return null;
    }

    const configContent = fs.readFileSync(cfConfigPath, "utf-8");
    const config: CFConfig = JSON.parse(configContent);

    // Validate required fields
    if (
      !config.AccessToken ||
      !config.Target ||
      !config.OrganizationFields?.GUID ||
      !config.SpaceFields?.GUID
    ) {
      return null;
    }

    return config;
  } catch {
    return null;
  }
}

/**
 * Check if user is logged into CF CLI with a valid token
 * @returns true if valid CF session exists
 */
export function isCFLoggedIn(): boolean {
  try {
    // Security: Use resolved cf binary path instead of bare "cf"
    const cfBinary = getCFBinary();
    // Try to execute a simple CF command to verify the token is valid
    // Using 'cf target' is fast and will fail if token is expired
    execSync(`"${cfBinary}" target`, {
      stdio: "pipe",
      encoding: "utf-8",
    });
    return true;
  } catch {
    // Token is missing, expired, or CF CLI is not working
    return false;
  }
}

/**
 * Allowlist of legitimate SAP Cloud Foundry landscape domains
 * This prevents SSRF attacks where an attacker manipulates ~/.cf/config.json
 * to point at an attacker-controlled domain, causing OAuth tokens to be leaked.
 *
 * CWE-918: Server-Side Request Forgery (SSRF)
 * CWE-522: Insufficiently Protected Credentials
 */
const SAP_CF_ALLOWED_DOMAINS = [
  // SAP BTP Cloud Foundry landscapes
  "sap.hana.ondemand.com", // Canary and production
  "hana.ondemand.com", // Legacy format

  // Regional SAP BTP landscapes
  "eu10.hana.ondemand.com",
  "eu11.hana.ondemand.com",
  "eu20.hana.ondemand.com",
  "eu30.hana.ondemand.com",
  "us10.hana.ondemand.com",
  "us20.hana.ondemand.com",
  "us21.hana.ondemand.com",
  "us30.hana.ondemand.com",
  "ap10.hana.ondemand.com",
  "ap11.hana.ondemand.com",
  "ap12.hana.ondemand.com",
  "ap20.hana.ondemand.com",
  "ap21.hana.ondemand.com",
  "br10.hana.ondemand.com",
  "ca10.hana.ondemand.com",
  "jp10.hana.ondemand.com",
  "jp20.hana.ondemand.com",
  "in30.hana.ondemand.com",
  "ch20.hana.ondemand.com",
  "ae20.hana.ondemand.com",
  "sa30.hana.ondemand.com",
];

/**
 * Validate that a CF API host is from a legitimate SAP BTP landscape
 * @param host The extracted host from CF target (e.g., "eu10.hana.ondemand.com")
 * @returns true if host is in the SAP allowlist, false otherwise
 */
function isValidSAPLandscape(host: string): boolean {
  // Exact match against allowlist
  if (SAP_CF_ALLOWED_DOMAINS.includes(host)) {
    return true;
  }

  // Check if host ends with any allowed domain (for subregions)
  // e.g., "eu10-004.hana.ondemand.com" should match "hana.ondemand.com"
  return SAP_CF_ALLOWED_DOMAINS.some(
    allowedDomain =>
      host === allowedDomain || host.endsWith(`.${allowedDomain}`)
  );
}

/**
 * Get Mobile Services Admin API URL from CF configuration
 * @param landscapeType Mobile Services landscape type
 * @returns Admin API URL or null if CF not logged in
 */
export function getMobileServicesAdminAPI(
  landscapeType: "Standard" | "Preview" = "Standard"
): string | null {
  const config = getCFConfig();
  if (!config) {
    return null;
  }

  // Extract base domain from CF target
  // Examples:
  // - https://api.cf.sap.hana.ondemand.com -> sap.hana.ondemand.com
  // - https://api.cf.eu10.hana.ondemand.com -> eu10.hana.ondemand.com
  let host = config.Target;

  // Remove protocol
  if (host.startsWith("https://")) {
    host = host.substring(8);
  } else if (host.startsWith("http://")) {
    host = host.substring(7);
  }

  // Remove 'api.cf.' prefix
  if (host.startsWith("api.cf.")) {
    host = host.substring(7);
  }

  // Remove port if present
  const portIndex = host.indexOf(":");
  if (portIndex > -1) {
    host = host.substring(0, portIndex);
  }

  // Remove trailing slash if present
  host = host.replace(/\/$/, "");

  // Security: Validate that the host is a legitimate SAP BTP landscape
  // This prevents SSRF attacks where an attacker manipulates ~/.cf/config.json
  // to cause OAuth tokens to be sent to attacker-controlled domains
  if (!isValidSAPLandscape(host)) {
    console.error(
      `[Security] Rejected CF target host '${host}' - not in SAP BTP landscape allowlist`
    );
    console.error(
      `[Security] This prevents sending OAuth tokens to potentially malicious domains`
    );
    throw new Error(
      `Security: CF target '${config.Target}' is not a recognized SAP BTP landscape. ` +
        `Refusing to send credentials to '${host}'. ` +
        `If this is a legitimate SAP landscape, please report this issue.`
    );
  }

  // Build admin API URL
  const subdomain =
    landscapeType === "Preview"
      ? "mobile-service-cockpit-api-preview"
      : "mobile-service-cockpit-api";

  const orgGuid = encodeURIComponent(config.OrganizationFields.GUID);
  const spaceGuid = encodeURIComponent(config.SpaceFields.GUID);

  return `https://${subdomain}.cfapps.${host}/cockpit/v1/org/${orgGuid}/space/${spaceGuid}`;
}

/**
 * Refresh CF token by calling `cf oauth-token`
 * This updates the token in ~/.cf/config.json
 * @returns true if token refresh was successful, false otherwise
 */
export function refreshCFToken(): boolean {
  try {
    console.error("[MDK MCP Server] Refreshing CF OAuth token...");

    // Security: Use resolved cf binary path instead of bare "cf"
    const cfBinary = getCFBinary();
    // Execute cf oauth-token command
    // This command refreshes the token and updates ~/.cf/config.json
    execSync(`"${cfBinary}" oauth-token`, {
      stdio: "pipe", // Suppress output
      encoding: "utf-8",
    });

    console.error("[MDK MCP Server] CF OAuth token refreshed successfully");
    return true;
  } catch (error) {
    console.error(
      `[MDK MCP Server] Failed to refresh CF token: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  }
}

/**
 * Get formatted error message for CF authentication issues with VS Code command
 * @returns User-friendly error message with Command Palette instructions and terminal option
 */
export function getCFAuthErrorMessage(): string {
  return `# Cloud Foundry Authentication Required

You have **two options** to authenticate:

## Option 1: Use VS Code Command Palette (Recommended)
1. Press **\`Cmd+Shift+P\`** (Mac) or **\`Ctrl+Shift+P\`** (Windows/Linux)
2. Type: **\`CF: Login to Cloud Foundry\`**
3. Press **Enter**
4. Follow the prompts in the Cloud Foundry Tools extension

## Option 2: Use Terminal
Run this command in your terminal:
\`\`\`bash
cf login --sso
\`\`\`

Then:
1. Visit the passcode URL shown
2. Copy the passcode from your browser
3. Paste it into the terminal
4. Select your organization and space

After completing authentication with either option, retry the deployment.`;
}
