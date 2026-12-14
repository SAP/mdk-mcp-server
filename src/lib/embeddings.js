import { pipeline, env } from "@huggingface/transformers";
import fs from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Environment variable configuration
const ALLOW_REMOTE_MODELS = process.env.MDK_ALLOW_REMOTE_MODELS !== "false"; // default true for backward compat
const LOCAL_MODEL_PATH = process.env.MDK_LOCAL_MODEL_PATH;
const DISABLE_EMBEDDINGS = process.env.MDK_DISABLE_EMBEDDINGS === "true";

// Lazy initialization - model only loaded when first needed
let MiniLM = null;
let modelLoadError = null;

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
    return MiniLM;
  } catch (error) {
    // in case the model cannot be loaded because of corrupted files, clear the cache and try again
    try {
      await fs.rm(path.join(env.cacheDir, packageName, modelName), {
        recursive: true,
        force: true,
      });
      MiniLM = await loadModel();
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
