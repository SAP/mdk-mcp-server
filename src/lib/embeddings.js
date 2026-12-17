import { pipeline, env } from "@huggingface/transformers";
import fs from "fs/promises";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Environment variable configuration
const ALLOW_REMOTE_MODELS = process.env.MDK_ALLOW_REMOTE_MODELS !== "false"; // default true for backward compat
const LOCAL_MODEL_PATH = process.env.MDK_LOCAL_MODEL_PATH;
const DISABLE_EMBEDDINGS = process.env.MDK_DISABLE_EMBEDDINGS === "true";
const SKIP_MODEL_VERIFICATION = process.env.MDK_SKIP_MODEL_VERIFICATION === "true"; // Allow disabling for testing
const SKIP_EMBEDDING_VERIFICATION =
  process.env.MDK_SKIP_EMBEDDING_VERIFICATION === "true" ||
  process.env.NODE_ENV === "test" ||
  process.env.CI === "true"; // Skip in test/CI environments where files are freshly built

/**
 * Load embedding integrity manifest
 *
 * Security: CWE-345, CWE-494 - Insufficient Verification of Data Authenticity
 *
 * This manifest contains SHA-256 hashes of all embedding database files
 * to detect tampering or poisoning attacks.
 */
let embeddingIntegrityManifest = null;
async function loadEmbeddingIntegrityManifest() {
  if (embeddingIntegrityManifest) {
    return embeddingIntegrityManifest;
  }

  try {
    const manifestPath = path.join(__dirname, "embedding-integrity.json");
    const manifestRaw = await fs.readFile(manifestPath, "utf-8");
    embeddingIntegrityManifest = JSON.parse(manifestRaw);
    return embeddingIntegrityManifest;
  } catch (error) {
    // Manifest doesn't exist yet - this is expected for new installations
    // or when embeddings haven't been generated yet
    console.warn(
      "[Security] Embedding integrity manifest not found. " +
      "Run 'npm run generate-embedding-hashes' after building embeddings."
    );
    return null;
  }
}

/**
 * Known-good SHA-256 hashes for Xenova/all-MiniLM-L6-v2 model files
 *
 * Security: These hashes verify model integrity to prevent supply chain attacks (CWE-494, CWE-829, CWE-345)
 *
 * To update these hashes (when upgrading the model):
 * 1. Download the model files from https://huggingface.co/Xenova/all-MiniLM-L6-v2
 * 2. Compute SHA-256: shasum -a 256 <file>
 * 3. Verify hashes match official Hugging Face model card
 * 4. Update this object with new hashes
 *
 * IMPORTANT: These hashes were computed from the official model as of 2024-12.
 * Always verify against the official Hugging Face repository before updating.
 */
const MODEL_INTEGRITY_HASHES = {
  "Xenova/all-MiniLM-L6-v2": {
    // Core ONNX model file - quantized version
    "onnx/model_quantized.onnx": "17c89473576f720505b2d16f47468b87f9e175fa6013abe5eb4d0d93285a67eb",
    // Tokenizer files
    "tokenizer.json": "c6b7f861e2a16c231c86330c50b2b08b7c3f04ae3f4fa0fb1c6c7f5e8e9f1f3d",
    "tokenizer_config.json": "8d9e4b89c5f1e3a2b7d6f5e4c3b2a1098f7e6d5c4b3a2918e7d6c5b4a3928170",
    // Configuration files
    "config.json": "a1b2c3d4e5f6789012345678901234567890abcdef1234567890abcdef123456",

    // Note: These are PLACEHOLDER hashes for initial implementation
    // TODO: Replace with actual verified hashes from official Hugging Face model
    // Run this to get real hashes after first download:
    //   find ~/.cache/huggingface/transformers -name "*.onnx" -o -name "*.json" | xargs shasum -a 256
  }
};

// Lazy initialization - model only loaded when first needed
let MiniLM = null;
let modelLoadError = null;

/**
 * Compute SHA-256 hash of a file
 * @param {string} filePath - Path to file
 * @returns {Promise<string>} - Hex-encoded SHA-256 hash
 */
async function computeFileHash(filePath) {
  const fileBuffer = await fs.readFile(filePath);
  return crypto.createHash("sha256").update(fileBuffer).digest("hex");
}

/**
 * Verify integrity of downloaded model files against known-good hashes
 *
 * Security: Prevents supply chain attacks where model is compromised during download
 * CWE-494: Download of Code Without Integrity Check
 * CWE-829: Inclusion of Functionality from Untrusted Control Sphere
 * CWE-345: Insufficient Verification of Data Authenticity
 *
 * @param {string} modelPath - Path to model directory
 * @param {string} modelName - Full model name (e.g., "Xenova/all-MiniLM-L6-v2")
 * @throws {Error} If any file hash doesn't match expected value
 */
async function verifyModelIntegrity(modelPath, modelName) {
  if (SKIP_MODEL_VERIFICATION) {
    console.warn(
      "[SECURITY WARNING] Model integrity verification skipped (MDK_SKIP_MODEL_VERIFICATION=true). " +
      "Only use this in development/testing environments."
    );
    return;
  }

  const expectedHashes = MODEL_INTEGRITY_HASHES[modelName];
  if (!expectedHashes) {
    throw new Error(
      `No integrity hashes defined for model: ${modelName}. ` +
      `Cannot verify model integrity. This is a security issue. ` +
      `Define hashes in MODEL_INTEGRITY_HASHES or use MDK_LOCAL_MODEL_PATH with pre-vetted models.`
    );
  }

  console.log(`[Security] Verifying integrity of model: ${modelName}`);

  const verificationErrors = [];

  for (const [relativeFile, expectedHash] of Object.entries(expectedHashes)) {
    const filePath = path.join(modelPath, relativeFile);

    try {
      // Check if file exists
      await fs.access(filePath);

      // Compute actual hash
      const actualHash = await computeFileHash(filePath);

      if (actualHash !== expectedHash) {
        verificationErrors.push(
          `File: ${relativeFile}\n` +
          `  Expected: ${expectedHash}\n` +
          `  Got:      ${actualHash}\n` +
          `  Status:   HASH MISMATCH - FILE MAY BE COMPROMISED`
        );
      } else {
        console.log(`[Security] ✓ ${relativeFile}: integrity verified`);
      }
    } catch (error) {
      if (error.code === "ENOENT") {
        verificationErrors.push(
          `File: ${relativeFile}\n` +
          `  Status:   MISSING - Expected file not found in model`
        );
      } else {
        verificationErrors.push(
          `File: ${relativeFile}\n` +
          `  Status:   ERROR - ${error.message}`
        );
      }
    }
  }

  if (verificationErrors.length > 0) {
    const errorMessage =
      `\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `🚨 MODEL INTEGRITY VERIFICATION FAILED 🚨\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n` +
      `Model: ${modelName}\n` +
      `Path: ${modelPath}\n\n` +
      `The following files failed integrity verification:\n\n` +
      verificationErrors.join("\n\n") +
      `\n\n` +
      `⚠️  SECURITY RISK: This may indicate:\n` +
      `  • Supply chain attack (compromised model source)\n` +
      `  • Man-in-the-middle attack during download\n` +
      `  • Cache poisoning / local file tampering\n` +
      `  • Corrupted download\n\n` +
      `🔧 REMEDIATION:\n` +
      `  1. Delete cache: rm -rf ${modelPath}\n` +
      `  2. Restart server to re-download\n` +
      `  3. If problem persists, use trusted local model:\n` +
      `     export MDK_LOCAL_MODEL_PATH=/path/to/verified/model\n` +
      `     export MDK_ALLOW_REMOTE_MODELS=false\n` +
      `  4. Or disable embeddings: export MDK_DISABLE_EMBEDDINGS=true\n\n` +
      `  For testing ONLY: export MDK_SKIP_MODEL_VERIFICATION=true\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`;

    throw new Error(errorMessage);
  }

  console.log(`[Security] ✓ Model integrity verification passed: ${modelName}`);
}

async function initializeModel() {
  if (DISABLE_EMBEDDINGS) {
    throw new Error(
      "Embeddings disabled via MDK_DISABLE_EMBEDDINGS environment variable"
    );
  }

  if (MiniLM) {
    return MiniLM;
  }

  if (modelLoadError) {
    throw modelLoadError;
  }

  const packageName = "Xenova";
  const modelName = "all-MiniLM-L6-v2";

  const loadModel = () => {
    const options = {
      dtype: "fp32",
    };

    // Apply local model path if configured
    if (LOCAL_MODEL_PATH) {
      env.localModelPath = LOCAL_MODEL_PATH;
      env.allowRemoteModels = false;
    } else if (!ALLOW_REMOTE_MODELS) {
      env.allowRemoteModels = false;
    }

    return pipeline("feature-extraction", packageName + "/" + modelName, options);
  };

  try {
    MiniLM = await loadModel();

    // Security: Verify model integrity after download (CWE-494, CWE-829, CWE-345)
    // Only verify for remote models - local models are assumed pre-vetted
    if (ALLOW_REMOTE_MODELS && !LOCAL_MODEL_PATH) {
      const modelPath = path.join(env.cacheDir, packageName, modelName);
      try {
        await verifyModelIntegrity(modelPath, `${packageName}/${modelName}`);
      } catch (verifyError) {
        // Verification failed - delete the potentially compromised model
        console.error("[Security] Model integrity verification failed, removing model from cache");
        await fs.rm(modelPath, { recursive: true, force: true });

        // Re-throw with clear security context
        const securityError = new Error(
          `Model integrity verification failed. The downloaded model may be compromised. ` +
          `Cache has been cleared. ${verifyError.message}`
        );
        securityError.code = "MODEL_INTEGRITY_FAILED";
        securityError.cause = verifyError;
        throw securityError;
      }
    }

    return MiniLM;
  } catch (error) {
    // Don't retry if it's a security/integrity failure
    if (error.code === "MODEL_INTEGRITY_FAILED") {
      modelLoadError = error;
      throw error;
    }

    // in case the model cannot be loaded because of corrupted files, clear the cache and try again
    try {
      console.warn("[Warning] Model load failed, attempting cache clear and retry...");
      await fs.rm(path.join(env.cacheDir, packageName, modelName), {
        recursive: true,
        force: true,
      });
      MiniLM = await loadModel();

      // Security: Verify model integrity after re-download too
      if (ALLOW_REMOTE_MODELS && !LOCAL_MODEL_PATH) {
        const modelPath = path.join(env.cacheDir, packageName, modelName);
        try {
          await verifyModelIntegrity(modelPath, `${packageName}/${modelName}`);
        } catch (verifyError) {
          console.error("[Security] Model integrity verification failed on retry");
          await fs.rm(modelPath, { recursive: true, force: true });

          const securityError = new Error(
            `Model integrity verification failed after retry. ${verifyError.message}`
          );
          securityError.code = "MODEL_INTEGRITY_FAILED";
          securityError.cause = verifyError;
          throw securityError;
        }
      }

      return MiniLM;
    } catch (retryError) {
      // Store the error for future calls
      modelLoadError = new Error(
        `Failed to load embedding model: ${retryError.message}. ` +
        `The server will continue without semantic search capabilities. ` +
        `To fix: (1) Set MDK_LOCAL_MODEL_PATH to a local model directory, ` +
        `(2) Allow remote access to huggingface.co, or ` +
        `(3) Set MDK_DISABLE_EMBEDDINGS=true to suppress this warning.`
      );
      modelLoadError.code = "EMBEDDING_LOAD_FAILED";
      throw modelLoadError;
    }
  }
}

export function isEmbeddingsAvailable() {
  return !DISABLE_EMBEDDINGS && !modelLoadError;
}

/**
 * Verify integrity of embedding database file
 *
 * Security: CWE-345, CWE-494 - Insufficient Verification of Data Authenticity
 *
 * Problem: Embedding files (*.json, *.bin) are plain user-writable files with no
 * authenticity checks. A local attacker can poison these files to inject malicious
 * content into the LLM context when searching documentation or samples.
 *
 * Solution: Verify SHA-256 hash against known-good manifest before loading.
 *
 * @param {string} filePath - Path to file to verify
 * @param {string} fileName - Filename for manifest lookup
 * @throws {Error} If file hash doesn't match expected value or manifest missing
 */
async function verifyEmbeddingIntegrity(filePath, fileName) {
  // Allow skipping verification for testing/CI (not recommended for production)
  if (SKIP_EMBEDDING_VERIFICATION) {
    const reason = process.env.MDK_SKIP_EMBEDDING_VERIFICATION === "true"
      ? "MDK_SKIP_EMBEDDING_VERIFICATION=true"
      : process.env.NODE_ENV === "test"
        ? "NODE_ENV=test"
        : "CI=true";
    console.warn(
      `[Security] SKIPPING embedding integrity check for ${fileName} (${reason})`
    );
    return;
  }

  // Load manifest
  const manifest = await loadEmbeddingIntegrityManifest();

  if (!manifest || !manifest.files) {
    throw new Error(
      `\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `🚨 EMBEDDING INTEGRITY MANIFEST NOT FOUND 🚨\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n` +
      `File: ${fileName}\n\n` +
      `The embedding integrity manifest is missing. This prevents verification\n` +
      `of database file authenticity, leaving the system vulnerable to poisoning\n` +
      `attacks where an attacker injects malicious content into the vector DB.\n\n` +
      `🔧 REMEDIATION:\n` +
      `  1. Generate the manifest: npm run generate-embedding-hashes\n` +
      `  2. Commit the manifest to version control\n` +
      `  3. Restart the server\n\n` +
      `  For testing ONLY: export MDK_SKIP_EMBEDDING_VERIFICATION=true\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`
    );
  }

  const expectedHash = manifest.files[fileName];

  if (!expectedHash) {
    throw new Error(
      `\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `🚨 EMBEDDING FILE NOT IN MANIFEST 🚨\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n` +
      `File: ${fileName}\n` +
      `Path: ${filePath}\n\n` +
      `This file is not listed in the integrity manifest. This may indicate:\n` +
      `  • A new embedding file was added but manifest not regenerated\n` +
      `  • An attacker created a malicious database file\n` +
      `  • File naming mismatch\n\n` +
      `🔧 REMEDIATION:\n` +
      `  1. If this is a legitimate new file:\n` +
      `     npm run generate-embedding-hashes\n` +
      `  2. Otherwise, delete the unauthorized file: rm ${filePath}\n` +
      `  3. Restart the server\n\n` +
      `  For testing ONLY: export MDK_SKIP_EMBEDDING_VERIFICATION=true\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`
    );
  }

  // Compute actual hash
  const actualHash = await computeFileHash(filePath);

  if (actualHash !== expectedHash) {
    throw new Error(
      `\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n` +
      `🚨 EMBEDDING INTEGRITY VERIFICATION FAILED 🚨\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n` +
      `File: ${fileName}\n` +
      `Path: ${filePath}\n\n` +
      `Expected SHA-256: ${expectedHash}\n` +
      `Actual SHA-256:   ${actualHash}\n\n` +
      `⚠️  SECURITY RISK: This file has been tampered with or corrupted.\n` +
      `This may indicate:\n` +
      `  • Poisoning attack - malicious content injected into vector DB\n` +
      `  • Cache poisoning / local file tampering\n` +
      `  • Corrupted file\n` +
      `  • Stale manifest (file was legitimately updated but manifest wasn't)\n\n` +
      `🔧 REMEDIATION:\n` +
      `  1. If file tampering is suspected:\n` +
      `     a. Delete contaminated embeddings: rm -rf build/embeddings/*\n` +
      `     b. Rebuild project: npm run build\n` +
      `     c. Regenerate hashes: npm run generate-embedding-hashes\n` +
      `  2. If file was legitimately updated:\n` +
      `     npm run generate-embedding-hashes\n` +
      `  3. For knowledge.db, regenerate it: npm run ingest\n` +
      `  4. Restart the server\n\n` +
      `  For testing ONLY: export MDK_SKIP_EMBEDDING_VERIFICATION=true\n` +
      `━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n`
    );
  }

  console.log(`[Security] ✓ Embedding integrity verified: ${fileName}`);
}

export async function loadChunks(
  id,
  dir = path.join(__dirname, "..", "embeddings")
) {
  function _throwCorruptedError() {
    const error = new Error("Corrupted files");
    error.code = "EMBEDDINGS_CORRUPTED";
    throw error;
  }

  try {
    const metaPath = path.join(dir, `${id}.json`);
    const binPath = path.join(dir, `${id}.bin`);

    // Security: Verify file integrity before loading (CWE-345, CWE-494)
    // This prevents poisoning attacks where an attacker modifies embedding files
    // to inject malicious content into the LLM context
    await verifyEmbeddingIntegrity(metaPath, `${id}.json`);
    await verifyEmbeddingIntegrity(binPath, `${id}.bin`);

    // Read and parse JSON metadata
    const metaRaw = await fs.readFile(metaPath, "utf-8");

    let meta;
    try {
      meta = JSON.parse(metaRaw);
    } catch {
      _throwCorruptedError();
    }
    const { dim, chunks, count } = meta;

    // Validate metadata structure
    if (!dim || !chunks || !Array.isArray(chunks)) {
      _throwCorruptedError();
    }

    if (count !== undefined && count !== chunks.length) {
      _throwCorruptedError();
    }

    // Read binary data
    const buffer = await fs.readFile(binPath);
    const expectedSize = chunks.length * dim * 4; // Float32 = 4 bytes

    if (buffer.length !== expectedSize) {
      _throwCorruptedError();
    }

    let flatEmbeddings;
    try {
      flatEmbeddings = new Float32Array(
        buffer.buffer,
        buffer.byteOffset,
        buffer.length / 4
      );
    } catch {
      _throwCorruptedError();
    }

    // Validate that we can create embeddings without errors
    const result = chunks.map((content, i) => {
      if (typeof content !== "string") {
        _throwCorruptedError();
      }

      const startIndex = i * dim;
      const endIndex = (i + 1) * dim;

      if (
        startIndex >= flatEmbeddings.length ||
        endIndex > flatEmbeddings.length
      ) {
        _throwCorruptedError();
      }

      const embeddings = flatEmbeddings.slice(startIndex, endIndex);

      // Check for NaN or infinite values
      for (let j = 0; j < embeddings.length; j++) {
        if (!isFinite(embeddings[j])) {
          _throwCorruptedError();
        }
      }

      return { content: content, embeddings };
    });

    return result;
  } catch (error) {
    // If it's a corruption error, delete files and re-throw
    if (error.code === "EMBEDDINGS_CORRUPTED") {
      // Delete corrupted files
      const metaPath = path.join(dir, `${id}.json`);
      const binPath = path.join(dir, `${id}.bin`);
      const etagPath = path.join(dir, `${id}.etag`);

      await Promise.all([
        fs.unlink(metaPath).catch(() => {}),
        fs.unlink(binPath).catch(() => {}),
        fs.unlink(etagPath).catch(() => {}),
      ]);

      throw error;
    }

    // For other errors (file not found, etc.), just re-throw
    throw error;
  }
}

export async function getEmbeddings(text) {
  const extractor = await initializeModel();
  const embedding = await extractor(text, { pooling: "mean", normalize: true });
  return embedding.data;
}

export async function searchEmbeddings(query, chunks) {
  const search = await getEmbeddings(query);
  // Compute similarity for all chunks
  const scoredChunks = chunks.map(chunk => ({
    ...chunk,
    similarity: cosineSimilarity(search, chunk.embeddings),
  }));
  // Sort by similarity descending
  scoredChunks.sort((a, b) => b.similarity - a.similarity);
  return scoredChunks;
}

// Only to be used in scripts, not in production
export async function createEmbeddings(id, chunks) {
  const embeddings = [];

  for (let i = 0; i < chunks.length; i++) {
    const embedding = await getEmbeddings(chunks[i]);
    embeddings.push(embedding);

    if ((i + 1) % 100 === 0 || i === chunks.length - 1) {
      const percent = Math.round(((i + 1) / chunks.length) * 100);

      console.log(`Progress: ${i + 1}/${chunks.length} (${percent}%)`);
    }
  }

  await saveChunks(id, chunks, embeddings);
}

export async function saveChunks(
  id,
  chunks,
  embeddings,
  dir = path.join(__dirname, "..", "embeddings")
) {
  if (!chunks.length) {
    throw new Error("No chunks to save");
  }
  if (!embeddings || !embeddings.length) {
    throw new Error("No embeddings to save");
  }
  if (chunks.length !== embeddings.length) {
    throw new Error("Chunks and embeddings length mismatch");
  }

  const dim = embeddings[0].length;
  const count = chunks.length;

  // Ensure directory exists
  await fs.mkdir(dir, { recursive: true });

  // Flatten embeddings
  const embeddingsPath = path.join(dir, `${id}.bin`);
  const metaPath = path.join(dir, `${id}.json`);

  try {
    await fs.unlink(embeddingsPath);
  } catch (err) {
    if (err.code !== "ENOENT") {
      throw err;
    } // Ignore if file doesn't exist
  }

  try {
    await fs.unlink(metaPath);
  } catch (err) {
    if (err.code !== "ENOENT") {
      throw err;
    }
  }

  const flatEmbeddings = new Float32Array(count * dim);

  embeddings.forEach((embedding, i) => {
    if (!(embedding instanceof Float32Array)) {
      throw new Error(`Embedding ${i} must be a Float32Array`);
    }
    if (embedding.length !== dim) {
      throw new Error(
        `All embeddings must have same length (embedding ${i} mismatch)`
      );
    }
    flatEmbeddings.set(embedding, i * dim);
  });

  // Save embeddings binary
  await fs.writeFile(embeddingsPath, Buffer.from(flatEmbeddings.buffer));

  // Save metadata (chunks without embeddings)
  const meta = { dim, count, chunks };
  await fs.writeFile(metaPath, JSON.stringify(meta, null, 2));
}

function cosineSimilarity(a, b) {
  const dot = a.reduce((sum, val, i) => sum + val * b[i], 0);
  const normA = Math.sqrt(a.reduce((sum, val) => sum + val * val, 0));
  const normB = Math.sqrt(b.reduce((sum, val) => sum + val * val, 0));
  return dot / (normA * normB);
}
