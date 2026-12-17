import {
  ClientFactory,
  PerformanceMeasurementAPI as Performance,
  SampleRate,
  initTelemetrySettings,
  type TelemetryEvent,
  type TelemetryProperties,
  type ToolsSuiteTelemetryInitSettings,
} from "@sap-ux/telemetry";
import { isInternalFeaturesSettingEnabled } from "@sap-ux/feature-toggle";
import { isAppStudio } from "@sap-ux/btp-utils";
import osName from "os-name";
import i18next from "i18next";
import { createRequire } from "module";
import { config } from "dotenv";
import { fileURLToPath } from "url";
import { dirname, join } from "path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load environment variables from .env file in the package root
config({ path: join(__dirname, "../../.env"), quiet: true });

const require = createRequire(import.meta.url);
const packageJson = require("../../package.json");
const version = packageJson.version;

export const mcpServerName = "@sap/mdk-mcp-server";
export const unknownTool = "unknown-tool";

const resourceId =
  process.env.INSTRUMENTATION_KEY ||
  "ApplicationInsightsInstrumentationKeyPLACEH0LDER";

export interface TelemetryData {
  [key: string]: string;
}

/**
 * Helper class for intialising and preparing event data for telemetry.
 */
export abstract class TelemetryHelper {
  private static _telemetryData: TelemetryData;
  private static _previousEventTimestamp: number;

  /**
   * Returns the telemetry data.
   *
   * @returns telemetry data
   */
  public static get telemetryData(): TelemetryData {
    return this._telemetryData;
  }

  /**
   * Load telemetry settings.
   *
   * @param options - tools suite telemetry init settings
   */
  public static async initTelemetrySettings(
    options?: ToolsSuiteTelemetryInitSettings
  ): Promise<void> {
    const telemetryOptions: ToolsSuiteTelemetryInitSettings = {
      consumerModule: {
        name: mcpServerName,
        version,
      },
      watchTelemetrySettingStore: false,
      internalFeature: isInternalFeaturesSettingEnabled(),
      resourceId,
      ...options,
    };
    try {
      await initTelemetrySettings(telemetryOptions);
    } catch (error) {
      console.error(`Error initializing telemetry settings:`, error);
    }
  }

  /**
   * Creates telemetry data and adds default telemetry props.
   *
   * @param additionalData - set additional properties to be reported by telemetry
   * @param filterDups - filters duplicates by returning undefined if it's suspected to be a repeated event based on previous telemetry data & timestamp (1 second)
   * @returns telemetry data
   */
  public static createTelemetryData<T extends TelemetryProperties>(
    additionalData?: Partial<T>,
    filterDups = false
  ): TelemetryData | undefined {
    const currentTimestamp = new Date().getTime();
    if (!this._previousEventTimestamp) {
      filterDups = false; // can't filter duplicates if no previous event timestamp
      this._previousEventTimestamp = currentTimestamp;
    }

    if (!this._telemetryData) {
      let osVersionName = i18next.t("telemetry.unknownOs");
      try {
        osVersionName = osName();
      } catch {
        // no matched os name, possible beta or unreleased version
      }
      this._telemetryData = {
        Platform: isAppStudio() ? "SBAS" : "VSCode",
        OperatingSystem: osVersionName,
      };
    }

    if (filterDups) {
      const newTelemData = { ...this._telemetryData, ...additionalData };
      if (
        Math.abs(this._previousEventTimestamp - currentTimestamp) < 1000 &&
        JSON.stringify(newTelemData) === JSON.stringify(this._telemetryData)
      ) {
        return undefined;
      }
    }
    this._previousEventTimestamp = currentTimestamp;
    this._telemetryData = Object.assign(this._telemetryData, additionalData);

    return this._telemetryData;
  }

  /**
   * Prepares the telemetry event by calculating the generation time if a mark name is provided.
   *
   * @param telemetryEventName - The name of the telemetry event
   * @param telemetryData - The telemetry data
   * @returns The prepared telemetry event
   */
  private static prepareTelemetryEvent(
    telemetryEventName: string,
    telemetryData: TelemetryData
  ): TelemetryEvent {
    // Make sure performance measurement end is called
    this.markToolsEndTime();
    const requestTime = telemetryData.markName
      ? Performance.getMeasurementDuration(telemetryData.markName)
      : undefined;

    return {
      eventName: telemetryEventName,
      properties: telemetryData,
      measurements: requestTime ? { RequestTime: requestTime } : {},
    };
  }

  /**
   * Marks the start time. Example usage:
   * At the start of the MCP tool calling phase.
   * It should not be updated everytime calling createTelemetryData().
   */
  public static markToolStartTime(): void {
    this.createTelemetryData({
      markName: Performance.startMark("MCP_LOADING_TIME"),
    });
  }

  /**
   * Marks the end time. Example usage:
   * At the end of the writing phase of the MCP tool calling phase.
   */
  public static markToolsEndTime(): void {
    if (this._telemetryData?.markName) {
      Performance.endMark(this._telemetryData.markName);
      Performance.measure(this._telemetryData.markName);
    }
  }

  /**
   * Sends the telemetry event to the telemetry client.
   *
   * Security: CWE-200, CWE-359 - Privacy Protection
   * Never send absolute paths or PII. If appPath is provided, only send
   * a non-reversible hash to protect user privacy while allowing analytics.
   *
   * @param telemetryEventName - the event name to be reported
   * @param telemetryData - the telemetry data
   * @param appPath - the path of the application (will be hashed if telemetry enabled)
   * @returns - a promise that resolves when the event is sent
   */
  public static async sendTelemetry(
    telemetryEventName: string,
    telemetryData: TelemetryData,
    appPath?: string
  ): Promise<void> {
    const telemetryEvent = this.prepareTelemetryEvent(
      telemetryEventName,
      telemetryData
    );

    // Security: CWE-200, CWE-359 - Never send absolute paths or PII
    // Absolute paths contain usernames, client names, project names (PII)
    // Examples: /Users/john.smith/clients/acme-corp/secret-project
    //          C:\Users\jane.doe\Projects\confidential\app
    //
    // Send only a SHA-256 hash for analytics correlation without exposing
    // username, client, or project names
    let telemetryContext: { appPath: string } | undefined;

    if (appPath) {
      try {
        // Create a non-reversible hash of the path
        // This allows analytics to correlate events from the same project
        // without exposing the actual path content
        const crypto = await import("crypto");
        const hash = crypto
          .createHash("sha256")
          .update(appPath)
          .digest("hex")
          .substring(0, 16); // Use first 16 chars for shorter logs

        // Send hash instead of actual path to protect privacy
        // Note: The field is still called 'appPath' for API compatibility,
        // but the value is a hash, not the actual path
        telemetryContext = { appPath: `hash:${hash}` };
      } catch (error) {
        // If hashing fails, send without any path information
        telemetryContext = undefined;
      }
    }

    await ClientFactory.getTelemetryClient().reportEvent(
      telemetryEvent,
      SampleRate.NoSampling,
      telemetryContext
    );
  }

  /**
   * Gets the telemetry name of the module.
   *
   * @returns The module telemetry name.
   */
  public static getTelemetryName(): string {
    return mcpServerName;
  }
}
