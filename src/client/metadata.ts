import type { GalleryMetadata, GalleryMetadataBatchResult, GalleryRef, GalleryTokenBatchResult, GalleryTokenResolution, PageRef } from "../types.js";

export function matchMetadataEntries(metadata: GalleryMetadata[], entries: GalleryRef[], includeMissing = false): GalleryMetadata[] {
  const byKey = new Map<string, GalleryMetadata>();
  const errors = new Map<number, GalleryMetadata>();
  for (const row of metadata) {
    if (row.token) byKey.set(`${row.gid}:${row.token.toLowerCase()}`, row);
    // The API can omit the token on failure. Never reuse a success by GID alone.
    else if (row.error) errors.set(Number(row.gid), row);
  }
  return entries.flatMap((entry) => {
    const result = byKey.get(`${entry.gid}:${entry.token.toLowerCase()}`) ?? errors.get(entry.gid);
    if (result) return [result];
    return includeMissing ? [{ ...entry, error: "E-Hentai API returned no metadata for this gallery" }] : [];
  });
}

export function summarizeMetadataBatch(galleries: GalleryMetadata[]): GalleryMetadataBatchResult {
  const successCount = galleries.filter((entry) => !entry.error).length;
  return { galleries, inputCount: galleries.length, successCount, errorCount: galleries.length - successCount, preservedOrder: true };
}

export function pageRefKey({ gid, pageToken, page }: PageRef): string {
  return `${gid}:${pageToken.toLowerCase()}:${page}`;
}

export function summarizeTokenBatch(entries: PageRef[], resolved: Map<string, GalleryTokenResolution>): GalleryTokenBatchResult {
  const results = entries.map((entry) => resolved.get(pageRefKey(entry))!);
  const successCount = results.filter((entry) => !entry.error).length;
  return { results, inputCount: entries.length, successCount, errorCount: entries.length - successCount, preservedOrder: true };
}