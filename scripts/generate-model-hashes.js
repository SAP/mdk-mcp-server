#!/usr/bin/env node

/**
 * Generate SHA-256 hashes for ML model files
 *
 * This script helps generate integrity hashes for the embedding model.
 * Run after first download to get real hashes for MODEL_INTEGRITY_HASHES.
 *
 * Usage:
 *   node scripts/generate-model-hashes.js
 *
 * The script will:
 * 1. Find the downloaded model in cache
 * 2. Compute SHA-256 for all model files
 * 3. Output hashes ready to paste into embeddings.js
 */

import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { env } from "@huggingface/transformers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function computeFileHash(filePath) {
  const fileBuffer = await fs.readFile(filePath);
  return crypto.createHash("sha256").update(fileBuffer).digest("hex");
}

async function findModelFiles(modelDir, baseDir = modelDir) {
  const hashes = {};

  try {
    const entries = await fs.readdir(modelDir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(modelDir, entry.name);

      if (entry.isDirectory()) {
        // Recurse into subdirectories
        const subHashes = await findModelFiles(fullPath, baseDir);
        Object.assign(hashes, subHashes);
      } else if (entry.isFile()) {
        // Compute hash for files
        const relativePath = path.relative(baseDir, fullPath);
        const hash = await computeFileHash(fullPath);
        hashes[relativePath] = hash;
      }
    }
  } catch (error) {
    console.error(`Error reading directory ${modelDir}:`, error.message);
  }

  return hashes;
}

async function generateModelHashes() {
  const packageName = "Xenova";
  const modelName = "all-MiniLM-L6-v2";
  const modelPath = path.join(env.cacheDir, packageName, modelName);

  console.log("🔍 Looking for model in cache...");
  console.log(`   Cache directory: ${env.cacheDir}`);
  console.log(`   Model path: ${modelPath}\n`);

  try {
    await fs.access(modelPath);
  } catch (error) {
    console.error("❌ Model not found in cache!");
    console.error("\n📥 To download the model:");
    console.error("   1. Run: npm start");
    console.error("   2. Wait for model to download");
    console.error("   3. Run this script again\n");
    process.exit(1);
  }

  console.log("✓ Model found, computing hashes...\n");

  const hashes = await findModelFiles(modelPath);

  if (Object.keys(hashes).length === 0) {
    console.error("❌ No files found in model directory!");
    process.exit(1);
  }

  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("📋 Generated Model Integrity Hashes");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  console.log("Copy and paste this into src/lib/embeddings.js:\n");

  console.log(`const MODEL_INTEGRITY_HASHES = {`);
  console.log(`  "${packageName}/${modelName}": {`);

  // Sort keys for consistent output
  const sortedKeys = Object.keys(hashes).sort();
  for (const file of sortedKeys) {
    console.log(`    "${file}": "${hashes[file]}",`);
  }

  console.log(`  }`);
  console.log(`};\n`);

  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
  console.log("⚠️  IMPORTANT: Security Verification Steps");
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n");

  console.log("Before using these hashes in production:");
  console.log("1. ✓ Verify download was from official Hugging Face");
  console.log("2. ✓ Compare with model card: https://huggingface.co/Xenova/all-MiniLM-L6-v2");
  console.log("3. ✓ Check no MITM proxy intercepted the download");
  console.log("4. ✓ Run from a trusted network");
  console.log("5. ✓ Consider downloading on multiple machines and comparing hashes\n");

  console.log("Found files:");
  for (const file of sortedKeys) {
    console.log(`  • ${file}`);
  }

  console.log(`\nTotal files: ${sortedKeys.length}`);
}

generateModelHashes().catch(error => {
  console.error("Error generating hashes:", error);
  process.exit(1);
});
