#!/usr/bin/env node

/**
 * Pre-packaging script to install ALL sharp platform binaries
 *
 * Sharp's @img/* platform packages are version- and ABI-coupled to the installed sharp.
 * A bundle assembled on one platform needs ALL platform binaries injected for cross-platform
 * compatibility.
 *
 * This script:
 * - Runs ONLY during CI/packaging (not on local installs to save bandwidth/disk)
 * - Reads sharp's optionalDependencies from node_modules/sharp/package.json
 * - Installs all missing platform packages with exact versions
 *
 * Run with: node scripts/install-sharp-platforms.js
 * Or add to CI workflow before npm pack/publish
 *
 * To force run locally: set INSTALL_ALL_SHARP_PLATFORMS=1
 */

import { existsSync, readFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Validate npm package name against npm naming rules
 * Security: Prevent command injection via crafted package names (CWE-78, CWE-77)
 *
 * @param {string} name - Package name to validate
 * @returns {boolean} - True if valid
 */
function isValidPackageName(name) {
  if (typeof name !== 'string' || name.length === 0) {
    return false;
  }

  // Max length for npm package names
  if (name.length > 214) {
    return false;
  }

  // Reject shell metacharacters and dangerous patterns
  const dangerousChars = /[;&|`$(){}[\]<>\\"\n\r\t ]/;
  if (dangerousChars.test(name)) {
    return false;
  }

  // npm package name rules:
  // - Can contain: lowercase letters, digits, hyphens, underscores, periods, @, /
  // - Scoped packages: @scope/name
  // - Must not start with . or _
  const npmNamePattern = /^(@[a-z0-9-_]+\/)?[a-z0-9-_]+([/.][a-z0-9-_]+)*$/;
  if (!npmNamePattern.test(name)) {
    return false;
  }

  // Additional security checks
  if (name.startsWith('.') || name.startsWith('_')) {
    return false;
  }

  // Reject if contains multiple @ symbols (command injection via @scope@version)
  if ((name.match(/@/g) || []).length > 1) {
    return false;
  }

  return true;
}

/**
 * Validate npm package version string
 * Security: Prevent command injection via crafted version strings (CWE-78, CWE-77)
 *
 * @param {string} version - Version string to validate
 * @returns {boolean} - True if valid
 */
function isValidVersion(version) {
  if (typeof version !== 'string' || version.length === 0) {
    return false;
  }

  // Max length for version strings
  if (version.length > 50) {
    return false;
  }

  // Reject shell metacharacters
  const dangerousChars = /[;&|`$(){}[\]<>\\"\n\r\t ]/;
  if (dangerousChars.test(version)) {
    return false;
  }

  // Semantic version pattern (with prerelease and build metadata)
  // Examples: 1.0.0, 1.2.3-alpha.1, 2.0.0+build.123
  const semverPattern = /^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.-]+)?(\+[a-zA-Z0-9.-]+)?$/;
  if (!semverPattern.test(version)) {
    return false;
  }

  return true;
}

// Only run in CI/packaging environments (skip on local installs to save bandwidth)
const isCI = process.env.CI === 'true' || process.env.CI === '1';
const forceInstall = process.env.INSTALL_ALL_SHARP_PLATFORMS === '1' || process.env.INSTALL_ALL_SHARP_PLATFORMS === 'true';
const isPackaging = process.env.npm_command === 'pack' || process.env.npm_lifecycle_event === 'pack';

if (!isCI && !forceInstall && !isPackaging) {
  console.log('ℹ️  Skipping sharp platform installation (not in CI/packaging mode)');
  console.log('   To install all platforms locally: INSTALL_ALL_SHARP_PLATFORMS=1 node scripts/install-sharp-platforms.js\n');
  process.exit(0);
}

console.log('\n🔍 Installing all sharp platform binaries for cross-platform compatibility...');

const sharpPackageJsonPath = join(__dirname, '..', 'node_modules', 'sharp', 'package.json');

if (!existsSync(sharpPackageJsonPath)) {
  console.log('⚠️  sharp package.json not found, skipping');
  process.exit(0);
}

// Read sharp's optionalDependencies
let sharpPackageJson;
try {
  const content = readFileSync(sharpPackageJsonPath, 'utf-8');
  sharpPackageJson = JSON.parse(content);
} catch (error) {
  console.error('❌ Failed to parse sharp package.json:', error.message);
  process.exit(1);
}

const optionalDeps = sharpPackageJson.optionalDependencies || {};
const sharpVersion = sharpPackageJson.version;

console.log(`📦 sharp version: ${sharpVersion}`);
console.log(`🌍 Found ${Object.keys(optionalDeps).length} platform packages\n`);

// Check which platforms are missing and validate them
const missingPlatforms = [];
const invalidEntries = [];

for (const [pkgName, version] of Object.entries(optionalDeps)) {
  // Security: Validate package name and version BEFORE using them
  if (!isValidPackageName(pkgName)) {
    invalidEntries.push({ pkgName, version, reason: 'Invalid package name' });
    console.warn(`⚠️  Skipping invalid package name: ${JSON.stringify(pkgName)}`);
    continue;
  }

  if (!isValidVersion(version)) {
    invalidEntries.push({ pkgName, version, reason: 'Invalid version format' });
    console.warn(`⚠️  Skipping invalid version for ${pkgName}: ${JSON.stringify(version)}`);
    continue;
  }

  const pkgPath = join(__dirname, '..', 'node_modules', pkgName);
  if (!existsSync(pkgPath)) {
    missingPlatforms.push({ name: pkgName, version: version });
  }
}

// Security: Report any suspicious entries
if (invalidEntries.length > 0) {
  console.error('\n🚨 SECURITY WARNING: Invalid entries detected in sharp package.json:');
  invalidEntries.forEach(entry => {
    console.error(`   - ${entry.reason}: ${JSON.stringify(entry.pkgName)}@${JSON.stringify(entry.version)}`);
  });
  console.error('\n   This may indicate a compromised sharp package.');
  console.error('   Installation will continue with valid packages only.\n');
}

if (missingPlatforms.length === 0) {
  console.log('✅ All sharp platform binaries already installed\n');
  process.exit(0);
}

console.log(`📥 Installing ${missingPlatforms.length} missing platform(s):\n`);
missingPlatforms.forEach(pkg => console.log(`   - ${pkg.name}@${pkg.version}`));

// Install missing platforms
try {
  console.log('\n🔧 Running npm install...');

  // Security: Use execFileSync instead of execSync to prevent shell injection
  // Pass arguments as array, not concatenated string
  const npmArgs = [
    'install',
    '--no-save',
    '--no-audit',
    '--force',
    ...missingPlatforms.map(pkg => `${pkg.name}@${pkg.version}`)
  ];

  // Execute npm with arguments array (no shell interpretation)
  execFileSync('npm', npmArgs, {
    stdio: 'inherit',
    cwd: join(__dirname, '..'),
    // Explicitly disable shell to prevent command injection
    shell: false
  });

  console.log('\n✅ All sharp platform binaries installed successfully!');
  console.log('   Bundle will now work on all supported platforms\n');

} catch (error) {
  console.error('\n❌ Failed to install sharp platform binaries:', error.message);
  console.error('   Bundle may not work on all platforms');
  process.exit(1);
}
