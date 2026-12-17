/**
 * Comprehensive input validation system for MDK MCP Server
 * This module provides robust validation for all user-provided data
 */

import path from "path";
import fs from "fs";
import { z } from "zod";

// Input size limits
const MAX_STRING_LENGTH = 10000;
const MAX_PATH_LENGTH = 1000;
const MAX_ENTITY_SETS = 50;

// Security: Define allowed base directories for file operations
// These directories represent workspace boundaries that folderRootPath can access
const ALLOWED_BASE_DIRECTORIES = [
  process.cwd(), // Current working directory (typically the user's workspace)
];

/**
 * Get the list of allowed base directories for path validation.
 * This can be called by tests or other modules to configure allowed paths.
 */
export function getAllowedBaseDirectories(): string[] {
  return [...ALLOWED_BASE_DIRECTORIES];
}

/**
 * Add an allowed base directory for path validation.
 * USE WITH CAUTION: Only add directories that are safe workspace roots.
 * The directory will be canonicalized (symlinks resolved) before adding.
 */
export function addAllowedBaseDirectory(directory: string): void {
  try {
    // Canonicalize the directory to resolve symlinks, matching validateSecurePath behavior
    const canonical = fs.realpathSync(path.resolve(directory));
    if (!ALLOWED_BASE_DIRECTORIES.includes(canonical)) {
      ALLOWED_BASE_DIRECTORIES.push(canonical);
    }
  } catch {
    // If directory doesn't exist yet, use resolved path
    const normalized = path.resolve(directory);
    if (!ALLOWED_BASE_DIRECTORIES.includes(normalized)) {
      ALLOWED_BASE_DIRECTORIES.push(normalized);
    }
  }
}

// Allowed characters for different input types - support Windows paths with drive letters and backslashes
// Note: space (0x20) is permitted for paths like "/Users/John Doe/project" but newlines/tabs are not
const SAFE_PATH_REGEX = /^[a-zA-Z0-9._\-/\\ :()]+$/;
const SAFE_PROMPT_REGEX = /^[\w\s.,;:!?()[\]{}"'=+/@#$%&*`~\n\r\t_-]+$/;
const COMPONENT_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const ENTITY_SET_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*$/;
export const APP_ID_REGEX = /^[a-zA-Z0-9._-]+$/;
export const EXTERNALS_REGEX = /^[@a-zA-Z0-9/_-]+$/;
export const RELATIVE_URL_REGEX = /^[a-zA-Z0-9/_.-]+$/;

/**
 * Validate that a file path is safe to read (no symlink escape)
 *
 * Security: CWE-59 (Improper Link Resolution Before File Access)
 *           CWE-22 (Path Traversal)
 *
 * Problem: fs.readFileSync() follows symlinks. An attacker can create a symlink
 * in their project pointing to sensitive files (SSH keys, credentials, /etc/passwd).
 * When the tool reads the symlink, it leaks the target file's content.
 *
 * Solution: Check if the path is a symlink. If it is, resolve the target and
 * validate it's within allowed workspace boundaries.
 *
 * @param filePath - Absolute path to file to validate
 * @param workspaceRoot - Workspace root that file must be within
 * @returns Validated absolute path (throws on violation)
 * @throws Error if file is a dangerous symlink or outside workspace
 */
export function validateFileIsNotDangerousSymlink(
  filePath: string,
  workspaceRoot: string
): string {
  // Resolve to absolute paths
  const absFilePath = path.resolve(filePath);
  const absWorkspaceRoot = path.resolve(workspaceRoot);

  // Check if file exists (use lstat which doesn't follow symlinks)
  let stats: fs.Stats;
  try {
    stats = fs.lstatSync(absFilePath);
  } catch (error) {
    throw new Error(`File does not exist: ${filePath}`);
  }

  if (stats.isSymbolicLink()) {
    // It's a symlink - check where it points
    const linkTarget = fs.readlinkSync(absFilePath);

    // Resolve the link target to an absolute path
    const resolvedTarget = path.isAbsolute(linkTarget)
      ? path.resolve(linkTarget)
      : path.resolve(path.dirname(absFilePath), linkTarget);

    // Check if the symlink target is within the workspace
    // Use realpath to get canonical path (follows all symlinks in the chain)
    let canonicalTarget: string;
    try {
      canonicalTarget = fs.realpathSync(resolvedTarget);
    } catch (error) {
      throw new Error(
        `Symlink target does not exist or is inaccessible: ${resolvedTarget}. ` +
          `Original symlink: ${filePath}. ` +
          `This may be a broken symlink or an attempt to access a restricted file.`
      );
    }

    const canonicalWorkspace = fs.realpathSync(absWorkspaceRoot);

    // Security: Ensure symlink target is within workspace boundaries
    if (!canonicalTarget.startsWith(canonicalWorkspace + path.sep)) {
      throw new Error(
        `Security violation: Symlink points outside workspace boundaries.\n` +
          `  Symlink: ${filePath}\n` +
          `  Points to: ${canonicalTarget}\n` +
          `  Workspace: ${canonicalWorkspace}\n` +
          `  This is blocked to prevent reading sensitive files (credentials, keys, /etc/passwd).`
      );
    }

    // Symlink is safe (points within workspace)
    console.log(
      `[Security] Validated symlink: ${filePath} -> ${canonicalTarget}`
    );
    return canonicalTarget;
  }

  // Not a symlink - return the original path
  return absFilePath;
}

/**
 * Safely write a file without following symlinks
 *
 * Security: CWE-59 (Improper Link Resolution Before File Access)
 *           CWE-73 (External Control of File Name or Path)
 *
 * Problem: fs.writeFileSync() follows symlinks. An attacker can plant a symlink
 * at the target path pointing to a sensitive file (e.g., ~/.ssh/authorized_keys).
 * When the tool writes to the symlink, it overwrites the target file.
 *
 * Solution: Check if the target path is a symlink. If it is a symlink pointing
 * outside the workspace, reject the write.
 *
 * @param filePath - Path where file should be written
 * @param content - Content to write
 * @param workspaceRoot - Workspace root that file must be within
 * @throws Error if file is a dangerous symlink
 */
export function safeWriteFile(
  filePath: string,
  content: string,
  workspaceRoot: string
): void {
  const absFilePath = path.resolve(filePath);
  const absWorkspaceRoot = path.resolve(workspaceRoot);

  // Check if something exists at this path (using lstat to detect broken symlinks)
  let stats: fs.Stats | null;
  try {
    stats = fs.lstatSync(absFilePath);
  } catch (err: unknown) {
    // File doesn't exist - safe to create
    stats = null;
  }

  if (stats) {
    if (stats.isSymbolicLink()) {
      // It's a symlink - check where it points
      const linkTarget = fs.readlinkSync(absFilePath);

      // Resolve the link target to an absolute path
      const resolvedTarget = path.isAbsolute(linkTarget)
        ? path.resolve(linkTarget)
        : path.resolve(path.dirname(absFilePath), linkTarget);

      // Get canonical path (this handles /var -> /private/var on macOS)
      let canonicalTarget: string;
      try {
        // Try to resolve - may fail if target doesn't exist yet
        canonicalTarget = fs.realpathSync(resolvedTarget);
      } catch {
        // Target doesn't exist - resolve the directory portion
        const dir = path.dirname(resolvedTarget);
        const base = path.basename(resolvedTarget);
        try {
          const canonicalDir = fs.realpathSync(dir);
          canonicalTarget = path.join(canonicalDir, base);
        } catch {
          // Directory also doesn't exist - use resolved path
          canonicalTarget = resolvedTarget;
        }
      }

      const canonicalWorkspace = fs.realpathSync(absWorkspaceRoot);

      // Security: Ensure symlink target is within workspace boundaries
      if (!canonicalTarget.startsWith(canonicalWorkspace + path.sep) &&
          canonicalTarget !== canonicalWorkspace) {
        throw new Error(
          `Security violation: Cannot write to symlink pointing outside workspace.\n` +
            `  File: ${filePath}\n` +
            `  Symlink points to: ${canonicalTarget}\n` +
            `  Workspace: ${canonicalWorkspace}\n` +
            `  This is blocked to prevent overwriting sensitive files (SSH keys, system files, etc.).`
        );
      }

      // Symlink is safe (points within workspace) - delete it and write normally
      console.log(
        `[Security] Removing safe symlink before write: ${filePath} -> ${canonicalTarget}`
      );
      fs.unlinkSync(absFilePath);
    }
  }

  // Safe to write - either no file exists, or we removed a safe symlink
  fs.writeFileSync(absFilePath, content, "utf-8");
}

// Define validation schemas using Zod
export const ValidationSchemas = {
  folderRootPath: z
    .string()
    .min(1, "Path cannot be empty")
    .max(MAX_PATH_LENGTH, `Path cannot exceed ${MAX_PATH_LENGTH} characters`)
    .regex(SAFE_PATH_REGEX, "Path contains invalid characters")
    .refine(
      path => !path.includes(".."),
      "Path cannot contain directory traversal sequences"
    )
    .refine(
      path => !path.includes("~"),
      "Path cannot contain home directory references"
    ),

  offline: z
    .boolean()
    .refine(val => val === undefined || val === true || val === false, {
      message: "Offline must be true or false if provided",
    })
    .default(false),

  templateType: z.enum(["crud", "list detail", "base"], {
    message: "Invalid template type",
  }),

  operation: z.enum(
    [
      "build",
      "deploy",
      "validate",
      "migrate",
      "show-qrcode",
      "open-mobile-app-editor",
    ],
    {
      message: "Invalid operation type",
    }
  ),

  controlType: z.enum(
    [
      "ObjectTable",
      "FormCell",
      "KeyValue",
      "ObjectHeader",
      "ContactTable",
      "SimplePropertyCollection",
      "ObjectCard",
      "DataTable",
      "KPIHeader",
      "ProfileHeader",
      "ObjectCollection",
      "Timeline",
      "TimelinePreview",
      "Calendar",
    ],
    {
      message: "Invalid control type",
    }
  ),

  layoutType: z.enum(
    [
      "Section",
      "BottomNavigation",
      "FlexibleColumnLayout",
      "SideDrawerNavigation",
      "Tabs",
      "Extension",
    ],
    {
      message: "Invalid layout type",
    }
  ),

  actionType: z.enum(
    [
      "CreateODataEntity",
      "UpdateODataEntity",
      "DeleteODataEntity",
      "CreateODataMedia",
      "InitializeOfflineOData",
      "DownloadOfflineOData",
      "UploadOfflineOData",
      "CancelDownloadOfflineOData",
      "CancelUploadOfflineOData",
      "ClearOfflineOData",
      "CloseOfflineOData",
      "CreateODataRelatedEntity",
      "CreateODataRelatedMedia",
      "CreateODataService",
      "DeleteODataMedia",
      "DownloadMediaOData",
      "LogMessage",
      "Message",
      "Navigation",
      "OpenODataService",
      "ProgressBanner",
      "PushNotificationRegister",
      "PushNotificationUnregister",
      "ReadODataService",
      "RemoveDefiningRequest",
      "SendRequest",
      "SetLevel",
      "SetState",
      "ToastMessage",
      "UndoPendingChanges",
      "UploadLog",
      "UploadODataMedia",
      "UploadStreamOData",
      "ChatCompletion",
      "PopoverMenu",
      "CheckRequiredFields",
      "ChangeSet",
      "OpenDocument",
      "Banner",
      "Filter",
    ],
    {
      message: "Invalid action type",
    }
  ),

  documentationOperation: z.enum(
    ["search", "component", "property", "example", "search-samples"],
    {
      message: "Invalid documentation operation type",
    }
  ),

  oDataEntitySets: z
    .string()
    .min(1, "Entity sets cannot be empty")
    .max(
      MAX_STRING_LENGTH,
      `Entity sets cannot exceed ${MAX_STRING_LENGTH} characters`
    )
    .refine(str => {
      const entitySets = str
        .split(",")
        .map(s => s.trim())
        .filter(s => s.length > 0);
      return entitySets.length <= MAX_ENTITY_SETS;
    }, `Cannot specify more than ${MAX_ENTITY_SETS} entity sets`)
    .refine(str => {
      const entitySets = str
        .split(",")
        .map(s => s.trim())
        .filter(s => s.length > 0);
      return entitySets.every(entity => ENTITY_SET_REGEX.test(entity));
    }, "Entity set names contain invalid characters"),

  componentName: z
    .string()
    .min(1, "Component name cannot be empty")
    .max(100, "Component name cannot exceed 100 characters")
    .regex(COMPONENT_NAME_REGEX, "Component name contains invalid characters"),

  propertyName: z
    .string()
    .min(1, "Property name cannot be empty")
    .max(100, "Property name cannot exceed 100 characters")
    .regex(COMPONENT_NAME_REGEX, "Property name contains invalid characters"),

  searchQuery: z
    .string()
    .min(1, "Search query cannot be empty")
    .max(500, "Search query cannot exceed 500 characters")
    .regex(SAFE_PROMPT_REGEX, "Search query contains invalid characters"),

  resultCount: z
    .number()
    .int("Result count must be an integer")
    .min(1, "Result count must be at least 1")
    .max(100, "Result count cannot exceed 100")
    .default(5),

  externals: z
    .array(z.string().min(1, "External package name cannot be empty"))
    .max(20, "Cannot specify more than 20 external packages")
    .refine(
      arr => arr.every(pkg => /^[@a-zA-Z0-9/_-]+$/.test(pkg)),
      "External package names contain invalid characters"
    )
    .default([]),

  applicationId: z
    .string()
    .min(1, "Application ID cannot be empty")
    .max(200, "Application ID cannot exceed 200 characters")
    .regex(/^[a-zA-Z0-9._-]+$/, "Application ID contains invalid characters"),

  destinationName: z
    .string()
    .min(1, "Destination name cannot be empty")
    .max(200, "Destination name cannot exceed 200 characters")
    .regex(/^[a-zA-Z0-9._-]+$/, "Destination name contains invalid characters"),

  odataContent: z
    .string()
    .min(1, "OData content cannot be empty")
    .max(10 * 1024 * 1024, "OData content cannot exceed 10MB")
    .refine(
      str => str.includes("<?xml") || str.includes("<edmx:Edmx"),
      "OData content must be valid XML metadata"
    ),

  // Mobile Services validation schemas
  landscapeType: z
    .enum(["Standard", "Preview"], {
      message: "Invalid landscape type",
    })
    .default("Standard"),

  mobileAppId: z
    .string()
    .min(1, "Mobile Services application ID cannot be empty")
    .max(200, "Mobile Services application ID cannot exceed 200 characters")
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "Mobile Services application ID contains invalid characters"
    ),

  pathSuffix: z
    .string()
    .max(500, "Path suffix cannot exceed 500 characters")
    .regex(/^[a-zA-Z0-9._\-/]*$/, "Path suffix contains invalid characters")
    .refine(
      value => !value.includes(".."),
      "Path suffix cannot contain '..' sequences (path traversal)"
    )
    .refine(
      value => !value.includes("//"),
      "Path suffix cannot contain '//' sequences"
    )
    .default(""),

  cfOrg: z
    .string()
    .min(1, "CF organization name cannot be empty")
    .max(200, "CF organization name cannot exceed 200 characters")
    .regex(
      /^[a-zA-Z0-9._-]+$/,
      "CF organization name contains invalid characters"
    )
    .optional(),

  cfSpace: z
    .string()
    .min(1, "CF space name cannot be empty")
    .max(200, "CF space name cannot exceed 200 characters")
    .regex(/^[a-zA-Z0-9._-]+$/, "CF space name contains invalid characters")
    .optional(),
};

/**
 * Validation error class with detailed error information
 */
export class ValidationError extends Error {
  public readonly field: string;
  public readonly value: unknown;
  public readonly issues: string[];

  constructor(field: string, value: unknown, issues: string[]) {
    super(`Validation failed for field '${field}': ${issues.join(", ")}`);
    this.name = "ValidationError";
    this.field = field;
    this.value = value;
    this.issues = issues;
  }
}

/**
 * Enhanced path validation with security checks
 * This function enforces strict workspace confinement to prevent path traversal attacks.
 *
 * Security measures:
 * 1. Canonicalization with fs.realpathSync to resolve symlinks
 * 2. Allowlist-based validation against ALLOWED_BASE_DIRECTORIES
 * 3. Proper path separator anchoring to prevent prefix bypass
 *
 * @param inputPath - The user-provided path to validate
 * @returns The canonicalized absolute path if valid
 * @throws ValidationError if the path is invalid or outside allowed directories
 */
export function validateSecurePath(inputPath: string): string {
  // First validate with schema for basic safety checks
  const result = ValidationSchemas.folderRootPath.safeParse(inputPath);
  if (!result.success) {
    throw new ValidationError(
      "path",
      inputPath,
      result.error.issues.map(i => i.message)
    );
  }

  // Resolve to absolute path
  const resolvedPath = path.resolve(inputPath);

  // Canonicalize the path to resolve symlinks (prevents symlink-based traversal)
  let canonicalPath: string;
  try {
    // realpathSync resolves all symlinks and returns the canonical absolute path
    canonicalPath = fs.realpathSync(resolvedPath);
  } catch {
    // If the path doesn't exist yet, we'll work with the resolved path
    // but still need to validate its parent exists and is within bounds
    const parentDir = path.dirname(resolvedPath);
    try {
      const canonicalParent = fs.realpathSync(parentDir);
      // Reconstruct the path with canonical parent
      canonicalPath = path.join(canonicalParent, path.basename(resolvedPath));
    } catch {
      throw new ValidationError("path", inputPath, [
        `Path or its parent directory does not exist: ${resolvedPath}`,
      ]);
    }
  }

  // Check if the canonical path is within allowed directories (ALLOWLIST approach)
  const isAllowed = ALLOWED_BASE_DIRECTORIES.some(allowedDir => {
    const normalizedAllowed = path.resolve(allowedDir);
    // Use path separator anchoring to prevent prefix bypass attacks
    // e.g., /home/user vs /home/user-evil
    return (
      canonicalPath === normalizedAllowed ||
      canonicalPath.startsWith(normalizedAllowed + path.sep)
    );
  });

  if (!isAllowed) {
    throw new ValidationError("path", inputPath, [
      `Access denied: Path '${inputPath}' is outside allowed workspace directories. ` +
        `Allowed directories: ${ALLOWED_BASE_DIRECTORIES.join(", ")}`,
    ]);
  }

  return canonicalPath;
}

/**
 * Sanitize user input by removing potentially dangerous characters
 */
export function sanitizeInput(input: string): string {
  return (
    input
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "") // Remove control characters
      .replace(/[<>]/g, "") // Remove angle brackets to prevent XML/HTML injection
      .trim()
  );
}

/**
 * Validate tool arguments for specific MDK tools
 */
export function validateToolArguments(
  toolName: string,
  args: Record<string, unknown>
): Record<string, unknown> {
  const validatedArgs: Record<string, unknown> = {};

  switch (toolName) {
    case "mdk-create": {
      validatedArgs.folderRootPath = validateSecurePath(
        String(args.folderRootPath)
      );

      // Validate scope
      const scopeSchema = z.enum(["project", "entity"], {
        message: "Invalid scope type",
      });
      validatedArgs.scope = scopeSchema.parse(args.scope);

      validatedArgs.templateType = ValidationSchemas.templateType.parse(
        args.templateType
      );
      validatedArgs.oDataEntitySets = ValidationSchemas.oDataEntitySets.parse(
        args.oDataEntitySets
      );
      validatedArgs.offline = ValidationSchemas.offline.parse(args.offline);

      // Validate optional CF org and space parameters
      if (args.cfOrg !== undefined) {
        validatedArgs.cfOrg = ValidationSchemas.cfOrg.parse(args.cfOrg);
      }
      if (args.cfSpace !== undefined) {
        validatedArgs.cfSpace = ValidationSchemas.cfSpace.parse(args.cfSpace);
      }

      // If one is provided, both must be provided
      if (
        (args.cfOrg !== undefined && args.cfSpace === undefined) ||
        (args.cfOrg === undefined && args.cfSpace !== undefined)
      ) {
        throw new ValidationError("cfOrg/cfSpace", args, [
          "Both cfOrg and cfSpace must be provided together, or neither",
        ]);
      }
      break;
    }

    case "mdk-gen": {
      // Validate artifact type
      const artifactTypeSchema = z.enum(["page", "action", "i18n", "rule"], {
        message: "Invalid artifact type",
      });
      validatedArgs.artifactType = artifactTypeSchema.parse(args.artifactType);

      const artifactType = validatedArgs.artifactType as string;

      // Validate artifact-specific parameters
      if (artifactType === "page") {
        validatedArgs.folderRootPath = validateSecurePath(
          String(args.folderRootPath)
        );

        // Validate page type
        const pageTypeSchema = z.enum(["databinding", "layout"], {
          message: "Invalid page type",
        });

        if (!args.pageType) {
          throw new ValidationError("pageType", args.pageType, [
            "Page type is required for page artifact",
          ]);
        }

        validatedArgs.pageType = pageTypeSchema.parse(args.pageType);
        const pageType = validatedArgs.pageType as string;

        if (pageType === "databinding") {
          if (!args.controlType) {
            throw new ValidationError("controlType", args.controlType, [
              "Control type is required for databinding pages",
            ]);
          }
          validatedArgs.controlType = ValidationSchemas.controlType.parse(
            args.controlType
          );

          // Optional: oDataEntitySets for databinding pages
          if (args.oDataEntitySets) {
            validatedArgs.oDataEntitySets =
              ValidationSchemas.oDataEntitySets.parse(args.oDataEntitySets);
          }
        } else if (pageType === "layout") {
          if (!args.layoutType) {
            throw new ValidationError("layoutType", args.layoutType, [
              "Layout type is required for layout pages",
            ]);
          }
          validatedArgs.layoutType = ValidationSchemas.layoutType.parse(
            args.layoutType
          );
        }
      } else if (artifactType === "action") {
        validatedArgs.folderRootPath = validateSecurePath(
          String(args.folderRootPath)
        );

        if (!args.actionType) {
          throw new ValidationError("actionType", args.actionType, [
            "Action type is required for action artifact",
          ]);
        }

        validatedArgs.actionType = ValidationSchemas.actionType.parse(
          args.actionType
        );

        // Optional: oDataEntitySets for action artifact
        if (args.oDataEntitySets) {
          validatedArgs.oDataEntitySets =
            ValidationSchemas.oDataEntitySets.parse(args.oDataEntitySets);
        }
      } else if (artifactType === "i18n") {
        validatedArgs.folderRootPath = validateSecurePath(
          String(args.folderRootPath)
        );
      } else if (artifactType === "rule") {
        if (!args.query) {
          throw new ValidationError("query", args.query, [
            "Query is required for rule artifact",
          ]);
        }
        validatedArgs.query = ValidationSchemas.searchQuery.parse(args.query);
      }
      break;
    }

    case "mdk-manage":
      validatedArgs.folderRootPath = validateSecurePath(
        String(args.folderRootPath)
      );
      validatedArgs.operation = ValidationSchemas.operation.parse(
        args.operation
      );

      // Optional: externals parameter for deploy operation
      if (args.externals !== undefined) {
        validatedArgs.externals = ValidationSchemas.externals.parse(
          args.externals
        );
      } else {
        validatedArgs.externals = [];
      }
      break;

    case "mdk-docs": {
      validatedArgs.folderRootPath = validateSecurePath(
        String(args.folderRootPath)
      );
      validatedArgs.operation = ValidationSchemas.documentationOperation.parse(
        args.operation
      );

      // Validate operation-specific parameters
      const operation = validatedArgs.operation as string;
      if (operation === "search" || operation === "search-samples") {
        if (!args.query) {
          throw new ValidationError("query", args.query, [
            "Query is required for search operation",
          ]);
        }
        validatedArgs.query = ValidationSchemas.searchQuery.parse(args.query);
        validatedArgs.N = ValidationSchemas.resultCount.parse(args.N || 5);
      } else if (operation === "component" || operation === "example") {
        if (!args.component_name) {
          throw new ValidationError("component_name", args.component_name, [
            "Component name is required for this operation",
          ]);
        }
        validatedArgs.component_name = ValidationSchemas.componentName.parse(
          args.component_name
        );
      } else if (operation === "property") {
        if (!args.component_name) {
          throw new ValidationError("component_name", args.component_name, [
            "Component name is required for property operation",
          ]);
        }
        if (!args.property_name) {
          throw new ValidationError("property_name", args.property_name, [
            "Property name is required for property operation",
          ]);
        }
        validatedArgs.component_name = ValidationSchemas.componentName.parse(
          args.component_name
        );
        validatedArgs.property_name = ValidationSchemas.propertyName.parse(
          args.property_name
        );
      }
      break;
    }

    case "mdk-save-metadata":
      validatedArgs.folderRootPath = validateSecurePath(
        String(args.folderRootPath)
      );
      validatedArgs.applicationId = ValidationSchemas.applicationId.parse(
        args.applicationId
      );
      validatedArgs.destinationName = ValidationSchemas.destinationName.parse(
        args.destinationName
      );
      validatedArgs.odataContent = ValidationSchemas.odataContent.parse(
        args.odataContent
      );
      break;

    case "mdk-list-mobile-apps":
      validatedArgs.landscapeType = ValidationSchemas.landscapeType.parse(
        args.landscapeType || "Standard"
      );
      break;

    case "mdk-get-mobile-app":
      validatedArgs.appId = ValidationSchemas.mobileAppId.parse(args.appId);
      validatedArgs.landscapeType = ValidationSchemas.landscapeType.parse(
        args.landscapeType || "Standard"
      );
      break;

    case "mdk-fetch-mobile-metadata":
      // Security: Use validateSecurePath to enforce workspace confinement
      // CWE-22: Path Traversal - prevent writing .service.metadata to system directories
      // CWE-1220: Insufficient Granularity of Access Control
      // This file is later trusted as project configuration by mdk-create/mdk-manage
      validatedArgs.folderRootPath = validateSecurePath(
        String(args.folderRootPath)
      );
      validatedArgs.appId = ValidationSchemas.mobileAppId.parse(args.appId);
      validatedArgs.destination = ValidationSchemas.destinationName.parse(
        args.destination
      );
      validatedArgs.pathSuffix = ValidationSchemas.pathSuffix.parse(
        args.pathSuffix || ""
      );
      validatedArgs.landscapeType = ValidationSchemas.landscapeType.parse(
        args.landscapeType || "Standard"
      );
      break;

    default:
      throw new ValidationError("toolName", toolName, ["Unknown tool name"]);
  }

  return validatedArgs;
}

/**
 * Generic input validation function
 */
export function validateInput<T>(
  schema: z.ZodSchema<T>,
  value: unknown,
  fieldName: string
): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ValidationError(
      fieldName,
      value,
      result.error.issues.map(i => i.message)
    );
  }
  return result.data;
}
