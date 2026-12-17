#!/usr/bin/env node

/**
 * Generate SHA-256 hashes for embedding database files
 *
 * Security: CWE-345, CWE-494 - Insufficient Verification of Data Authenticity
 *
 * This script computes integrity hashes for all embedding files to detect tampering.
 * Run after building embeddings and commit the generated manifest to version control.
 *
 * Usage: node scripts/generate-embedding-hashes.js
 */

import fs from "fs/promises";
import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function computeFileHash(filePath) {
  const fileBuffer = await fs.readFile(filePath);
  return crypto.createHash("sha256").update(fileBuffer).digest("hex");
}

async function generateEmbeddingHashes() {
  const buildDir = path.join(__dirname, "..", "build");
  const embeddingsDir = path.join(buildDir, "embeddings");

  console.log("Generating embedding file hashes...");
  console.log(`Embeddings directory: ${embeddingsDir}`);

  // Check if embeddings directory exists
  try {
    await fs.access(embeddingsDir);
  } catch (error) {
    console.error(`Error: Embeddings directory not found: ${embeddingsDir}`);
    console.error("Please build the project first: npm run build");
    process.exit(1);
  }

  const hashes = {};

  // Find all .json and .bin files
  const files = await fs.readdir(embeddingsDir);

  for (const file of files) {
    if (file.endsWith(".json") || file.endsWith(".bin")) {
      const filePath = path.join(embeddingsDir, file);
      const stats = await fs.stat(filePath);

      if (stats.isFile()) {
        console.log(`Computing hash for: ${file}`);
        const hash = await computeFileHash(filePath);
        hashes[file] = hash;
        console.log(`  ${hash}`);
      }
    }
  }

  // Also hash knowledge.db if it exists
  const knowledgeDbPath = path.join(buildDir, "knowledge.db");
  try {
    await fs.access(knowledgeDbPath);
    console.log(`Computing hash for: knowledge.db`);
    const hash = await computeFileHash(knowledgeDbPath);
    hashes["knowledge.db"] = hash;
    console.log(`  ${hash}`);
  } catch (error) {
    console.log("Note: knowledge.db not found (run 'npm run ingest' to create it)");
  }

  // Write manifest to src/lib/embedding-integrity.json
  const manifestPath = path.join(__dirname, "..", "src", "lib", "embedding-integrity.json");

  const manifest = {
    generated: new Date().toISOString(),
    algorithm: "sha256",
    files: hashes,
    _note: "This file contains SHA-256 hashes of embedding database files. Any modification to these files will be detected and rejected. To regenerate: npm run generate-embedding-hashes"
  };

  await fs.writeFile(
    manifestPath,
    JSON.stringify(manifest, null, 2) + "\n",
    "utf-8"
  );

  console.log(`\n✓ Manifest written to: ${manifestPath}`);
  console.log(`✓ Total files hashed: ${Object.keys(hashes).length}`);
  console.log("\nCommit this manifest to version control.");
}

generateEmbeddingHashes().catch(error => {
  console.error("Error generating hashes:", error);
  process.exit(1);
});
