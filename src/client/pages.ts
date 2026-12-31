import { EhError } from "../errors.js";
import type { EhSite, GalleryRef, GalleryPagesResult } from "../types.js";

export function tagDefinitionCacheKey(tag: string): string {
  return `tag-definition:${tag.replace(/\s+/g, "_").toLowerCase()}`;
}

export function tagDefinitionUrl(tag: string): string {
  return `https://ehwiki.org/wiki/${encodeURIComponent(tag.replace(/\s+/g, "_"))}`;
}

export function galleryCacheKey(kind: string, site: EhSite, ref: GalleryRef, suffix = ""): string {
  return `${kind}:${site}:${ref.gid}:${ref.token}${suffix}`;
}

export function popularCacheKey(site: EhSite): string {
  return `popular:${site}`;
}

export function galleryPagesCacheKey(site: string, gid: number, token: string, previewPage: number): string {
  return `pages:${site}:${gid}:${token}:${previewPage}`;
}

export function imagePageCacheKey(site: string, gid: number, pageToken: string, page: number): string {
  return `image:${site}:${gid}:${pageToken}:${page}`;
}

export async function collectGalleryPages(
  first: GalleryPagesResult,
  site: EhSite,
  fetchPage: (index: number) => Promise<GalleryPagesResult>,
) {
  const { totalPages } = first;
  const pages = new Map<number, GalleryPagesResult["pages"][number]>();
  let previewPagesFetched = 0;
  let batch = first;
  for (;;) {
    const previous = pages.size;
    for (const page of batch.pages) {
      if (page.page >= 1 && page.page <= totalPages) pages.set(page.page, page);
    }
    previewPagesFetched++;
    // Each additional request must contribute a new image within the original budget.
    if (batch.totalPages !== totalPages || pages.size === previous) {
      throw new EhError("PARSE_ERROR", `Gallery page enumeration incomplete: expected ${totalPages}, received ${pages.size}`, {
        retryable: false, site, stage: "gallery-pages",
      });
    }
    if (pages.size === totalPages) break;
    batch = await fetchPage(previewPagesFetched);
  }
  return { totalPages, pages: [...pages.values()].sort((a, b) => a.page - b.page), previewPagesFetched };
}
