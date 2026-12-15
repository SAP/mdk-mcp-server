// Type definitions for ./lib/embeddings.js

/**
 * Check if embeddings are available (not disabled and no load errors).
 * @returns true if embeddings can be used, false otherwise
 */
export function isEmbeddingsAvailable(): boolean;

/**
 * Generates embeddings for an array of texts.
 * @param id Id of embedding vectors.
 * @param texts Array of input strings to embed.
 * @returns Promise that resolves when embeddings are created and saved
 * @throws Error if embedding model cannot be loaded
 */
export function createEmbeddings(id: string, texts: string[]): Promise<void>;

export function loadChunks(id: string, dir?: string): Promise<string[]>;

export interface SearchResult {
  content: string;
  similarity: number;
}

export function searchEmbeddings(query: string, chunks: string[]): Promise<SearchResult[]>;
