import axios, { AxiosInstance } from "axios";

/**
 * Sanitize an axios error to remove sensitive information before logging
 *
 * Security: CWE-532, CWE-200 - Exposure of Sensitive Information Through Log Files
 *
 * Problem: Axios errors contain full request config including Authorization headers
 * with bearer tokens. Logging these errors exposes credentials to anyone with log access.
 *
 * Solution: Extract only safe error information (status, message, URL without credentials)
 * and never include headers, tokens, or full error objects in logs.
 *
 * @param error - The error to sanitize
 * @returns Safe error object without credentials
 */
function sanitizeErrorForLogging(error: unknown): {
  message: string;
  status?: number;
  statusText?: string;
  method?: string;
  url?: string;
} {
  if (axios.isAxiosError(error)) {
    // Extract only safe information from axios error
    const safeError: {
      message: string;
      status?: number;
      statusText?: string;
      method?: string;
      url?: string;
    } = {
      message: error.message || "Unknown error",
    };

    // Add HTTP status if available
    if (error.response) {
      safeError.status = error.response.status;
      safeError.statusText = error.response.statusText;
    }

    // Add method (GET, POST, etc.)
    if (error.config?.method) {
      safeError.method = error.config.method.toUpperCase();
    }

    // Add URL but sanitize it to remove query parameters and credentials
    if (error.config?.url) {
      try {
        const url = new URL(error.config.url);
        // Remove username/password from URL
        url.username = "";
        url.password = "";
        // Remove query parameters (may contain sensitive data)
        url.search = "";
        // Remove hash (unlikely to have sensitive data, but be safe)
        url.hash = "";
        safeError.url = url.toString();
      } catch {
        // If URL parsing fails, omit it rather than including potentially malformed URL
        safeError.url = "[URL parsing failed]";
      }
    }

    return safeError;
  }

  // For non-axios errors, just return the message
  if (error instanceof Error) {
    return {
      message: error.message,
    };
  }

  return {
    message: String(error),
  };
}

/**
 * Mobile Services application structure
 */
export interface MobileServicesApp {
  name: string;
  displayName: string;
  services: Array<{
    name: string;
    parameters?: {
      endpointConfigurations?: MobileServicesDestination[];
    };
  }>;
  security?: {
    name: string;
    oauth_settings?: Array<{
      client_id: string;
      redirect_url: string;
    }>;
  };
  apis?: Array<{
    type: string;
    url: string;
  }>;
}

/**
 * Mobile Services destination configuration
 */
export interface MobileServicesDestination {
  endPointName: string;
  endPointAddress?: string;
  cloudDestinationName?: string;
  ssoMethod?: string;
  useCloudConnector?: boolean;
}

/**
 * Client for interacting with SAP Mobile Services Admin API
 */
export class MobileServicesClient {
  private axios: AxiosInstance;

  constructor(
    private adminAPI: string,
    private cfToken: string
  ) {
    this.axios = axios.create({
      baseURL: adminAPI,
      headers: {
        Authorization: cfToken,
        "X-Requested-With": "application/json",
      },
      // Security: CWE-770, CWE-400 - Limit response sizes to prevent resource exhaustion
      // 10MB matches mdk-create's parse guard and prevents OOM from oversized metadata
      maxContentLength: 10 * 1024 * 1024, // 10MB
      maxBodyLength: 10 * 1024 * 1024, // 10MB
      // CVE-2026-40895: Strip sensitive headers on redirect to prevent leaking to attacker-controlled domains
      beforeRedirect: (options, _responseDetails) => {
        // Remove all custom headers that could leak sensitive data on redirect
        if (options.headers) {
          delete options.headers["X-SMP-CONDUIT-REQ-BODY"];
          delete options.headers["X-Requested-With"];
          delete options.headers["x-smp-conduit-req-body"];
          delete options.headers["x-requested-with"];
        }
      },
    });
  }

  /**
   * List all Mobile Services applications in current space
   * Filters to only include apps with proxy service (OData destinations)
   */
  async listApplications(): Promise<MobileServicesApp[]> {
    try {
      const response = await this.axios.get("/apps");
      const apps: MobileServicesApp[] = response.data;

      // Filter to only apps with proxy service
      return apps.filter(
        app =>
          Array.isArray(app.services) &&
          app.services.some(s => s.name === "proxy")
      );
    } catch (error) {
      // Security: CWE-532, CWE-200 - Sanitize error before throwing
      const safeError = sanitizeErrorForLogging(error);
      if (axios.isAxiosError(error)) {
        // eslint-disable-next-line preserve-caught-error -- Security: Never include cause, it contains bearer tokens
        throw new Error(
          `Failed to list Mobile Services applications: ${safeError.message}` +
            (safeError.status ? ` (HTTP ${safeError.status})` : "")
        );
      }
      // eslint-disable-next-line preserve-caught-error -- Security: Never include cause, it may contain sensitive data
      throw new Error(`Failed to list applications: ${safeError.message}`);
    }
  }

  /**
   * Get details of a specific Mobile Services application
   */
  async getApplication(appId: string): Promise<MobileServicesApp> {
    try {
      const response = await this.axios.get(`/app/${appId}`);
      return response.data;
    } catch (error) {
      // Security: CWE-532, CWE-200 - Sanitize error before throwing
      const safeError = sanitizeErrorForLogging(error);
      if (axios.isAxiosError(error)) {
        if (error.response?.status === 404) {
          // eslint-disable-next-line preserve-caught-error -- Security: Never include cause, it contains bearer tokens
          throw new Error(
            `Mobile Services application '${appId}' not found (HTTP 404)`
          );
        }
        // eslint-disable-next-line preserve-caught-error -- Security: Never include cause, it contains bearer tokens
        throw new Error(
          `Failed to get application details: ${safeError.message}` +
            (safeError.status ? ` (HTTP ${safeError.status})` : "")
        );
      }
      // eslint-disable-next-line preserve-caught-error -- Security: Never include cause, it may contain sensitive data
      throw new Error(`Failed to get application: ${safeError.message}`);
    }
  }

  /**
   * Get list of destinations configured in a Mobile Services application
   */
  async getDestinations(appId: string): Promise<MobileServicesDestination[]> {
    const app = await this.getApplication(appId);

    const proxyService = app.services?.find(s => s.name === "proxy");
    if (!proxyService?.parameters?.endpointConfigurations) {
      return [];
    }

    return proxyService.parameters.endpointConfigurations;
  }

  /**
   * Fetch OData metadata from a Mobile Services destination
   * Uses the Mobile Services conduit/proxy pattern
   */
  async fetchMetadata(
    appId: string,
    destination: string,
    pathSuffix: string = ""
  ): Promise<string> {
    try {
      // Security: Build metadata URL with proper validation to prevent path traversal (CWE-22, CWE-918)
      let metadataUrl: string;

      try {
        // Parse destination as URL to validate it and enable safe path manipulation
        const baseUrl = new URL(destination);

        if (pathSuffix) {
          // Additional security check: reject path traversal sequences
          // This is defense-in-depth; validation.ts should already reject these
          if (pathSuffix.includes("..")) {
            throw new Error(
              "Invalid path suffix: contains '..' sequence (path traversal attempt)"
            );
          }

          if (pathSuffix.includes("//")) {
            throw new Error(
              "Invalid path suffix: contains '//' sequence (URL confusion attempt)"
            );
          }

          // Normalize path: ensure it starts with / if not empty
          const normalizedPath = pathSuffix.startsWith("/")
            ? pathSuffix
            : "/" + pathSuffix;

          // Append to base URL pathname (URL class handles normalization)
          baseUrl.pathname =
            baseUrl.pathname.replace(/\/$/, "") + normalizedPath;
        }

        // Add /$metadata endpoint
        baseUrl.pathname = baseUrl.pathname.replace(/\/$/, "") + "/$metadata";

        // Get the final URL
        metadataUrl = baseUrl.toString();

        // Security: Verify the final URL stays within destination boundaries
        // The final URL must start with the original destination (same origin + path prefix)
        const originalUrl = new URL(destination);
        const finalUrl = new URL(metadataUrl);

        // Check same origin (protocol + host + port)
        if (finalUrl.origin !== originalUrl.origin) {
          throw new Error(
            "Invalid path suffix: results in different origin (SSRF attempt)"
          );
        }

        // Check path containment: final path must start with original path
        // This prevents traversal above the destination's base path
        const originalPath = originalUrl.pathname.replace(/\/$/, "");
        const finalPath = finalUrl.pathname;

        // For containment check, we need to ensure final path is under original path
        // The final path (without /$metadata) should start with the original path
        const finalPathWithoutMetadata = finalPath.replace(/\/\$metadata$/, "");

        if (
          !finalPathWithoutMetadata.startsWith(originalPath) &&
          originalPath !== "" // Allow empty base path (root level)
        ) {
          throw new Error(
            "Invalid path suffix: escapes destination path boundary (path traversal)"
          );
        }
      } catch (error) {
        // If URL parsing fails, it's not a valid destination
        if (error instanceof Error && error.message.includes("Invalid")) {
          throw error; // Re-throw our validation errors
        }
        // eslint-disable-next-line preserve-caught-error -- URL parsing error, doesn't contain sensitive data but no need for cause
        throw new Error(
          `Invalid destination URL: ${destination}. ${error instanceof Error ? error.message : String(error)}`
        );
      }

      // Create conduit request
      const conduit = {
        appId,
        encapsulateResponse: true,
        method: "GET",
        url: metadataUrl,
      };

      // Encode conduit request in base64
      const conduitBody = Buffer.from(JSON.stringify(conduit)).toString(
        "base64"
      );

      // Make request through conduit
      const url = `/app/${appId}/service/proxy/Admin/proxy/v1/conduitWithHeaderContent`;
      const response = await this.axios.get(url, {
        headers: {
          "X-SMP-CONDUIT-REQ-BODY": conduitBody,
          "X-Requested-With": "XMLHttpRequest",
          Accept: "application/xml",
        },
      });

      // Decode response
      const body = response.data;
      if (body.status?.code === 200 && body.bodyBase64) {
        // Security: CWE-770, CWE-400 - Validate base64 size before decoding
        // Base64 decoding has ~4x memory amplification, so check encoded size first
        const base64Size = body.bodyBase64.length;
        const MAX_BASE64_SIZE = 10 * 1024 * 1024; // 10MB base64 → ~7.5MB decoded

        if (base64Size > MAX_BASE64_SIZE) {
          throw new Error(
            `Metadata response too large: ${(base64Size / 1024 / 1024).toFixed(2)}MB base64-encoded. ` +
              `Maximum allowed: ${(MAX_BASE64_SIZE / 1024 / 1024).toFixed(2)}MB. ` +
              `The backend metadata is too large to process safely.`
          );
        }

        const decoded = Buffer.from(body.bodyBase64, "base64").toString(
          "utf-8"
        );

        // Security: CWE-770, CWE-400 - Validate decoded size to prevent OOM and stranding
        // This matches mdk-create's 10MB parse guard to ensure the file remains usable
        const decodedSize = Buffer.byteLength(decoded, "utf-8");
        const MAX_DECODED_SIZE = 10 * 1024 * 1024; // 10MB

        if (decodedSize > MAX_DECODED_SIZE) {
          throw new Error(
            `Decoded metadata too large: ${(decodedSize / 1024 / 1024).toFixed(2)}MB. ` +
              `Maximum allowed: ${(MAX_DECODED_SIZE / 1024 / 1024).toFixed(2)}MB. ` +
              `The backend metadata exceeds safe processing limits and would cause mdk-create to fail.`
          );
        }

        return decoded;
      }

      throw new Error(
        `Failed to fetch metadata: Status ${body.status?.code || "unknown"}`
      );
    } catch (error) {
      // Security: CWE-532, CWE-200 - Never log or re-throw errors with bearer tokens
      // Sanitize error to remove Authorization headers and other sensitive data
      const safeError = sanitizeErrorForLogging(error);

      if (axios.isAxiosError(error)) {
        if (error.response?.status === 404) {
          // Don't include the original error as cause - it contains bearer tokens
          // eslint-disable-next-line preserve-caught-error -- Security: Never include cause, it contains bearer tokens
          throw new Error(
            `Destination '${destination}' not found in Mobile Services app '${appId}'. ` +
              `Please check the destination name and ensure it's configured in Mobile Services. ` +
              `(HTTP ${safeError.status})`
          );
        }
        // Don't include the original error as cause - it contains bearer tokens
        // eslint-disable-next-line preserve-caught-error -- Security: Never include cause, it contains bearer tokens
        throw new Error(
          `Failed to fetch metadata: ${safeError.message}` +
            (safeError.status ? ` (HTTP ${safeError.status})` : "")
        );
      }
      // eslint-disable-next-line preserve-caught-error -- Security: Never include cause, it may contain sensitive data
      throw new Error(`Failed to fetch metadata: ${safeError.message}`);
    }
  }

  /**
   * Check if a destination exists in a Mobile Services application
   */
  async destinationExists(
    appId: string,
    destination: string
  ): Promise<boolean> {
    try {
      const destinations = await this.getDestinations(appId);
      return destinations.some(d => d.endPointName === destination);
    } catch {
      return false;
    }
  }
}

/**
 * Create a Mobile Services client instance
 * @param adminAPI Mobile Services Admin API URL
 * @param cfToken CF access token (should include "bearer " prefix)
 */
export function createMobileServicesClient(
  adminAPI: string,
  cfToken: string
): MobileServicesClient {
  return new MobileServicesClient(adminAPI, cfToken);
}
