import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import type {
  AccessDiagnostics,
  AllGalleryPagesResult,
  ArchiveOptionsResult,
  EhSite,
  FavoriteCategoriesResult,
  FavoriteDetailResult,
  FavoritesOptions,
  FileSearchResult,
  GalleryBatchSearchOptions,
  GalleryBatchSearchResult,
  GalleryDetailResult,
  GalleryCommentsResult,
  GalleryListResult,
  GalleryMetadata,
  GalleryMetadataBatchResult,
  GalleryPagesResult,
  GalleryRef,
  GalleryTorrent,
  GalleryTokenResolution,
  GalleryTokenBatchResult,
  GalleryVersionComparison,
  GalleryWorkSearchOptions,
  GalleryWorkSearchResult,
  IdentityCookies,
  ImagePageResult,
  PageRef,
  SearchOptions,
  SimilarGallerySearchResult,
  TagDefinitionResult,
  TagTranslationDatabase,
  TagTranslationSearchResult,
} from "./types.js";
import { apiUrl, buildFavoritesUrl, buildHashSearchUrl, buildSearchUrl, buildWatchedUrl, galleryTorrentsUrl, galleryUrl, pageUrl } from "./urls.js";
import { assertNotChallengePage, parseArchiveOptions, parseFavoriteCategories, parseFavoriteDetail, parseGalleryComments, parseGalleryDetail, parseGalleryList, parseGalleryPages, parseImagePage, parseTagDefinition, parseTorrents } from "./parsers.js";
import { SerialRateLimiter } from "./rate-limiter.js";
import { AsyncTtlCache } from "./cache.js";
import { parseTagTranslationDatabase, searchTranslatedTags } from "./tag-translations.js";
import { organizeGalleryWorks, workOmissionReason } from "./gallery-works.js";
import { extractSimilarGalleryTitle } from "./gallery-title.js";
import { VERSION } from "./version.js";
import { EhError } from "./errors.js";
import { isFavoritesPage, isLoginPage, authRejected, authRequired, validateCookies } from "./client/auth.js";
import { matchMetadataEntries, summarizeMetadataBatch, pageRefKey, summarizeTokenBatch } from "./client/metadata.js";
import { collectGallerySearchPages, deduplicateGallerySummaries, toBatchSearchResult, addGalleryCandidate, compareGalleryMetadata } from "./client/search.js";
import { tagDefinitionCacheKey, tagDefinitionUrl, galleryCacheKey, popularCacheKey, galleryPagesCacheKey, imagePageCacheKey, collectGalleryPages } from "./client/pages.js";
import { createHttpRequester, readResponseText, readTextWithLimit } from "./client/transport.js";
const TAG_TRANSLATION_DATABASE_URL = "https://raw.githubusercontent.com/EhTagTranslation/Database/release/db.text.json";
const TAG_TRANSLATION_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;
const TAG_TRANSLATION_MAX_BYTES = 8 * 1024 * 1024;

function quoteSearchValue(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || /["\r\n]/u.test(trimmed)) throw new Error("Similar-gallery search value is invalid");
  return `"${trimmed}"`;
}

export interface EhClientOptions {
  fetch?: typeof fetch;
  cookies?: IdentityCookies;
  userAgent?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  searchIntervalMs?: number;
  pageIntervalMs?: number;
  apiIntervalMs?: number;
  shortCacheTtlMs?: number;
  popularCacheTtlMs?: number;
  longCacheTtlMs?: number;
  maxLocalFileBytes?: number;
  searchLimiter?: SerialRateLimiter;
  pageLimiter?: SerialRateLimiter;
  apiLimiter?: SerialRateLimiter;
}

export class EhClient {
  readonly #fetch: typeof fetch;
  readonly #cookies?: IdentityCookies;
  readonly #userAgent: string;
  readonly #timeoutMs: number;
  readonly #maxRetries: number;
  readonly #retryBaseMs: number;
  readonly #searchLimiter: SerialRateLimiter;
  readonly #pageLimiter: SerialRateLimiter;
  readonly #apiLimiter: SerialRateLimiter;
  readonly #cache = new AsyncTtlCache();
  readonly #shortCacheTtlMs: number;
  readonly #popularCacheTtlMs: number;
  readonly #longCacheTtlMs: number;
  readonly #maxLocalFileBytes: number;
  readonly #httpRequest: (url: string, site: EhSite, init?: RequestInit) => Promise<Response>;

  constructor(options: EhClientOptions = {}) {
    validateCookies(options.cookies);
    this.#fetch = options.fetch ?? fetch;
    this.#cookies = options.cookies;
    this.#userAgent = options.userAgent ?? `eh-index-mcp/${VERSION}`;
    this.#timeoutMs = options.timeoutMs ?? 30_000;
    this.#maxRetries = options.maxRetries ?? 2;
    this.#retryBaseMs = options.retryBaseMs ?? 1_000;
    this.#searchLimiter = options.searchLimiter ?? new SerialRateLimiter(options.searchIntervalMs ?? 3_000);
    this.#pageLimiter = options.pageLimiter ?? new SerialRateLimiter(options.pageIntervalMs ?? 1_000);
    this.#apiLimiter = options.apiLimiter ?? new SerialRateLimiter(options.apiIntervalMs ?? 1_250);
    this.#shortCacheTtlMs = options.shortCacheTtlMs ?? 30_000;
    this.#popularCacheTtlMs = options.popularCacheTtlMs ?? 60_000;
    this.#longCacheTtlMs = options.longCacheTtlMs ?? 300_000;
    this.#maxLocalFileBytes = options.maxLocalFileBytes ?? 32 * 1024 * 1024;
    this.#httpRequest = createHttpRequester({
      fetch: this.#fetch,
      cookies: this.#cookies,
      userAgent: this.#userAgent,
      timeoutMs: this.#timeoutMs,
      maxRetries: this.#maxRetries,
      retryBaseMs: this.#retryBaseMs,
    });
  }

  #cached<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    return ttlMs > 0 ? this.#cache.getOrLoad(key, ttlMs, loader) : loader();
  }

  async #request(url: string, site: EhSite, init: RequestInit = {}): Promise<Response> {
    return this.#httpRequest(url, site, init);
  }

  async #readJson<T>(response: Response, site: EhSite): Promise<T> {
    const text = await readResponseText(response, site);
    try {
      return JSON.parse(text) as T;
    } catch (error) {
      assertNotChallengePage(text, site);
      throw new EhError("PARSE_ERROR", "E-Hentai API returned malformed JSON", {
        retryable: false,
        site,
        stage: "api-json",
        cause: error,
      });
    }
  }

  async getGalleryMetadata(entries: GalleryRef[], site: EhSite = "e-hentai"): Promise<GalleryMetadata[]> {
    return matchMetadataEntries(await this.#fetchMetadata(entries, site), entries);
  }

  async #fetchMetadata(entries: GalleryRef[], site: EhSite): Promise<GalleryMetadata[]> {
    if (entries.length === 0) return [];
    if (entries.length > 25) throw new Error("Gallery metadata accepts at most 25 entries per request");
    const refKey = ({ gid, token }: GalleryRef) => `${gid}:${token.toLowerCase()}`;
    const uniqueEntries = [...new Map(entries.map((entry) => [refKey(entry), entry])).values()];
    const key = `gdata:${site}:${JSON.stringify(uniqueEntries)}`;
    return this.#cached(key, this.#longCacheTtlMs, () => this.#apiLimiter.run(async () => {
      const response = await this.#request(apiUrl(site), site, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "gdata", gidlist: uniqueEntries.map(({ gid, token }) => [gid, token]), namespace: 1 }),
      });
      const body = await this.#readJson<{ gmetadata?: GalleryMetadata[]; error?: string }>(response, site);
      if (body.error) throw new EhError("UPSTREAM_ERROR", `E-Hentai API error: ${body.error}`, {
        retryable: false,
        site,
        stage: "api-response",
      });
      if (!Array.isArray(body.gmetadata)) throw new EhError("PARSE_ERROR", "E-Hentai API returned malformed gallery metadata", {
        retryable: false,
        site,
        stage: "api-response",
      });
      return body.gmetadata;
    }));
  }

  async getGalleryMetadataBatch(entries: GalleryRef[], site: EhSite = "e-hentai"): Promise<GalleryMetadataBatchResult> {
    const galleries: GalleryMetadata[] = [];
    for (let index = 0; index < entries.length; index += 25) {
      const batch = entries.slice(index, index + 25);
      const results = await this.#fetchMetadata(batch, site);
      galleries.push(...matchMetadataEntries(results, batch, true));
    }
    return summarizeMetadataBatch(galleries);
  }

  async resolveGalleryToken(ref: PageRef, site: EhSite = "e-hentai"): Promise<GalleryRef> {
    return this.#apiLimiter.run(async () => {
      const response = await this.#request(apiUrl(site), site, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method: "gtoken", pagelist: [[ref.gid, ref.pageToken, ref.page]] }),
      });
      const body = await this.#readJson<{ tokenlist?: Array<GalleryRef & { error?: string }>; error?: string }>(response, site);
      if (body.error) throw new EhError("UPSTREAM_ERROR", `E-Hentai API error: ${body.error}`, {
        retryable: false,
        site,
        stage: "api-response",
      });
      const result = body.tokenlist?.[0];
      if (!result || result.error || !result.token) {
        throw new EhError("NOT_FOUND", `Could not resolve gallery token${result?.error ? `: ${result.error}` : ""}`, {
          retryable: false,
          site,
          stage: "api-response",
        });
      }
      if (Number(result.gid) !== ref.gid) {
        throw new EhError("PARSE_ERROR", `E-Hentai API returned a mismatched gallery token row: expected gid ${ref.gid}, received ${result.gid}`, {
          retryable: false,
          site,
          stage: "api-response",
        });
      }
      return { gid: result.gid, token: result.token };
    });
  }

  async resolveGalleryTokensBatch(entries: PageRef[], site: EhSite = "e-hentai"): Promise<GalleryTokenBatchResult> {
    if (entries.length < 1 || entries.length > 500) {
      throw new Error("Batch gallery-token resolution requires between 1 and 500 entries");
    }
    const uniqueEntries = [...new Map(entries.map((entry) => [pageRefKey(entry), entry])).values()];
    const resolved = new Map<string, GalleryTokenResolution>();
    for (let index = 0; index < uniqueEntries.length; index += 25) {
      const batch = uniqueEntries.slice(index, index + 25);
      const rows = await this.#apiLimiter.run(async () => {
        const response = await this.#request(apiUrl(site), site, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ method: "gtoken", pagelist: batch.map(({ gid, pageToken, page }) => [gid, pageToken, page]) }),
        });
        const body = await this.#readJson<{ tokenlist?: Array<{ gid: number; token?: string; error?: string }>; error?: string }>(response, site);
        if (body.error) throw new EhError("UPSTREAM_ERROR", `E-Hentai API error: ${body.error}`, {
          retryable: false,
          site,
          stage: "api-response",
        });
        if (!Array.isArray(body.tokenlist)) throw new EhError("PARSE_ERROR", "E-Hentai API returned malformed gallery tokens", {
          retryable: false,
          site,
          stage: "api-response",
        });
        return body.tokenlist;
      });
      batch.forEach((entry, offset) => {
        const row = rows[offset];
        if (row && Number(row.gid) !== entry.gid) {
          throw new EhError("PARSE_ERROR", `E-Hentai API returned a mismatched gallery token row: expected gid ${entry.gid}, received ${row.gid}`, {
            retryable: false,
            site,
            stage: "api-response",
          });
        }
        resolved.set(pageRefKey(entry), row?.token
          ? { ...entry, token: row.token }
          : { ...entry, error: row?.error ?? "E-Hentai API returned no result for this page" });
      });
    }
    return summarizeTokenBatch(entries, resolved);
  }

  async search(options: SearchOptions): Promise<GalleryListResult> {
    const site = options.site ?? "e-hentai";
    const url = buildSearchUrl(options);
    const key = `search:${url}`;
    return this.#cached(key, this.#shortCacheTtlMs, () => this.#searchLimiter.run(async () => {
      const response = await this.#request(url, site);
      return parseGalleryList(await readResponseText(response, site), site);
    }));
  }

  async searchBatch(options: GalleryBatchSearchOptions): Promise<GalleryBatchSearchResult> {
    const { galleries, pagesScanned, next } = await collectGallerySearchPages(options, (searchOptions) => this.search(searchOptions));
    return toBatchSearchResult(galleries, pagesScanned, next);
  }

  async findSimilarGalleries(ref: GalleryRef, site: EhSite = "e-hentai"): Promise<SimilarGallerySearchResult> {
    const metadata = (await this.getGalleryMetadata([ref], site))[0];
    if (!metadata || metadata.error) {
      throw new Error(metadata?.error ?? "E-Hentai API returned no metadata for the gallery");
    }

    const title = extractSimilarGalleryTitle(metadata.title) ?? extractSimilarGalleryTitle(metadata.title_jpn);
    let strategy: SimilarGallerySearchResult["strategy"];
    let query: string;
    if (title) {
      strategy = "title";
      query = quoteSearchValue(title);
    } else {
      const artist = metadata.tags?.find((tag) => tag.startsWith("artist:"))?.slice("artist:".length).trim();
      if (artist) {
        strategy = "artist";
        query = `artist:${quoteSearchValue(artist)}$`;
      } else if (metadata.uploader?.trim()) {
        strategy = "uploader";
        query = `uploader:${quoteSearchValue(metadata.uploader)}`;
      } else {
        throw new Error("Gallery has no extractable title, artist tag, or uploader for similar-gallery search");
      }
    }

    return { strategy, query, result: await this.search({ site, query }) };
  }

  async searchGalleryWorks(options: GalleryWorkSearchOptions): Promise<GalleryWorkSearchResult> {
    const { galleries, pagesScanned, next } = await collectGallerySearchPages(options, (searchOptions) => this.search({ ...searchOptions, site: options.site ?? "e-hentai" }));
    const site = options.site ?? "e-hentai";
    const refs = deduplicateGallerySummaries(galleries).map(({ gid, token }) => ({ gid, token }));
    const batch = await this.getGalleryMetadataBatch(refs, site);
    // Batch rows follow input order, including errors that have no token of their own.
    const omissions: GalleryWorkSearchResult["omissions"] = [];
    let metadataErrorCount = 0;
    refs.forEach((ref, index) => {
      const reason = workOmissionReason(batch.galleries[index]);
      if (!reason) return;
      omissions.push({ ...ref, site, reason });
      if (reason === "metadata_error") metadataErrorCount++;
    });
    const untitledCount = omissions.length - metadataErrorCount;
    if (refs.length && omissions.length === refs.length) {
      throw new EhError(metadataErrorCount ? "UPSTREAM_ERROR" : "PARSE_ERROR",
        `No usable metadata for ${refs.length} matches (${metadataErrorCount} failed, ${untitledCount} untitled).`,
        { retryable: false, site, stage: "work-metadata" });
    }
    return {
      ...organizeGalleryWorks(batch.galleries, site),
      pagesScanned,
      searchedGalleryCount: galleries.length,
      duplicateCount: galleries.length - refs.length,
      partial: omissions.length > 0,
      metadataErrorCount,
      untitledCount,
      omissions,
      truncated: next !== null,
      next,
    };
  }

  async searchByHash(sha1: string, site: EhSite = "e-hentai"): Promise<GalleryListResult> {
    const key = `hash:${site}:${sha1.toLowerCase()}`;
    return this.#cached(key, this.#shortCacheTtlMs, () => this.#searchLimiter.run(async () => {
      const response = await this.#request(buildHashSearchUrl(sha1, site), site);
      return parseGalleryList(await readResponseText(response, site), site);
    }));
  }

  async searchByFile(path: string, site: EhSite = "e-hentai"): Promise<FileSearchResult> {
    if (!isAbsolute(path)) throw new Error("Local image path must be an absolute path");
    const absolutePath = resolve(path);
    const information = await stat(absolutePath);
    if (!information.isFile()) throw new Error("Local image path must point to a regular file");
    if (information.size > this.#maxLocalFileBytes) {
      throw new Error(`Local image exceeds the ${this.#maxLocalFileBytes}-byte limit`);
    }
    const hash = createHash("sha1");
    for await (const chunk of createReadStream(absolutePath)) hash.update(chunk);
    const sha1 = hash.digest("hex");
    return { path: absolutePath, size: information.size, sha1, result: await this.searchByHash(sha1, site) };
  }

  async searchFavorites(options: FavoritesOptions): Promise<GalleryListResult> {
    const site = options.site ?? "e-hentai";
    if (!this.#cookies?.memberId || !this.#cookies.passHash) {
      throw authRequired("Favorites require EH_MEMBER_ID and EH_PASS_HASH credentials", site, "favorites");
    }
    const key = `favorites:${site}:${JSON.stringify(options)}`;
    return this.#cached(key, this.#shortCacheTtlMs, () => this.#searchLimiter.run(async () => {
      const response = await this.#request(buildFavoritesUrl(options), site);
      const html = await readResponseText(response, site);
      if (isLoginPage(html)) {
        throw authRejected("E-Hentai favorites credentials expired or were rejected; refresh EH_MEMBER_ID and EH_PASS_HASH", site, "favorites");
      }
      return parseGalleryList(html, site);
    }));
  }

  async searchWatched(options: SearchOptions): Promise<GalleryListResult> {
    const site = options.site ?? "e-hentai";
    if (!this.#cookies?.memberId || !this.#cookies.passHash) {
      throw authRequired("Watched searches require EH_MEMBER_ID and EH_PASS_HASH credentials", site, "watched");
    }
    const key = `watched:${site}:${JSON.stringify(options)}`;
    return this.#cached(key, this.#shortCacheTtlMs, () => this.#searchLimiter.run(async () => {
      const response = await this.#request(buildWatchedUrl(options), site);
      const html = await readResponseText(response, site);
      if (isLoginPage(html)) {
        throw authRejected("E-Hentai watched credentials expired or were rejected; refresh EH_MEMBER_ID and EH_PASS_HASH", site, "watched");
      }
      return parseGalleryList(html, site);
    }));
  }

  async getFavoriteCategories(site: EhSite = "e-hentai"): Promise<FavoriteCategoriesResult> {
    if (!this.#cookies?.memberId || !this.#cookies.passHash) {
      throw authRequired("Favorite categories require EH_MEMBER_ID and EH_PASS_HASH credentials", site, "favorites");
    }
    return this.#searchLimiter.run(async () => {
      const response = await this.#request(buildFavoritesUrl({ site, category: "all" }), site);
      const html = await readResponseText(response, site);
      if (isLoginPage(html)) throw authRejected("E-Hentai favorite credentials expired or were rejected", site, "favorites");
      return parseFavoriteCategories(html, site);
    });
  }

  async getFavoriteDetail(ref: GalleryRef, site: EhSite = "e-hentai"): Promise<FavoriteDetailResult> {
    if (!this.#cookies?.memberId || !this.#cookies.passHash) {
      throw authRequired("Favorite detail requires EH_MEMBER_ID and EH_PASS_HASH credentials", site, "favorites");
    }
    const host = site === "exhentai" ? "exhentai.org" : "e-hentai.org";
    const popupUrl = new URL(`https://${host}/gallerypopups.php`);
    popupUrl.search = new URLSearchParams({ gid: String(ref.gid), t: ref.token, act: "addfav" }).toString();
    const popupHtml = await this.#pageLimiter.run(async () => {
      const response = await this.#request(popupUrl.toString(), site);
      const html = await readResponseText(response, site);
      if (isLoginPage(html)) throw authRejected("E-Hentai favorite credentials expired or were rejected", site, "favorites");
      return html;
    });
    const listHtml = await this.#searchLimiter.run(async () => {
      const response = await this.#request(buildFavoritesUrl({ site, category: "all", query: `gid:${ref.gid}` }), site);
      const html = await readResponseText(response, site);
      if (isLoginPage(html)) throw authRejected("E-Hentai favorite credentials expired or were rejected", site, "favorites");
      return html;
    });
    return parseFavoriteDetail(popupHtml, listHtml, ref, site);
  }

  async popular(site: EhSite = "e-hentai"): Promise<GalleryListResult> {
    return this.#cached(popularCacheKey(site), this.#popularCacheTtlMs, () => this.#pageLimiter.run(async () => {
      const response = await this.#request(`https://${site === "exhentai" ? "exhentai.org" : "e-hentai.org"}/popular`, site);
      return parseGalleryList(await readResponseText(response, site), site);
    }));
  }

  async getGalleryDetail(ref: GalleryRef, site: EhSite = "e-hentai"): Promise<GalleryDetailResult> {
    return this.#cached(galleryCacheKey("detail", site, ref), this.#longCacheTtlMs, () => this.#pageLimiter.run(async () => {
      const response = await this.#request(galleryUrl(ref, site), site);
      return parseGalleryDetail(await readResponseText(response, site), ref, site);
    }));
  }

  async getGalleryComments(ref: GalleryRef, site: EhSite = "e-hentai", includeHidden = false): Promise<GalleryCommentsResult> {
    return this.#cached(galleryCacheKey("comments", site, ref, `:${includeHidden}`), this.#longCacheTtlMs, () => this.#pageLimiter.run(async () => {
      const url = new URL(galleryUrl(ref, site));
      if (includeHidden) url.searchParams.set("hc", "1");
      const response = await this.#request(url.toString(), site);
      return { comments: parseGalleryComments(await readResponseText(response, site), site), includeHidden };
    }));
  }

  async getTorrents(ref: GalleryRef, site: EhSite = "e-hentai"): Promise<GalleryTorrent[]> {
    return this.#cached(galleryCacheKey("torrents", site, ref), this.#longCacheTtlMs, () => this.#pageLimiter.run(async () => {
      const response = await this.#request(galleryTorrentsUrl(ref, site), site);
      return parseTorrents(await readResponseText(response, site), site);
    }));
  }

  async getArchiveOptions(ref: GalleryRef, site: EhSite = "e-hentai"): Promise<ArchiveOptionsResult> {
    if (!this.#cookies?.memberId || !this.#cookies.passHash) {
      throw authRequired("Archive options require EH_MEMBER_ID and EH_PASS_HASH credentials", site, "archive");
    }
    return this.#pageLimiter.run(async () => {
      const host = site === "exhentai" ? "exhentai.org" : "e-hentai.org";
      const url = new URL(`https://${host}/archiver.php`);
      url.search = new URLSearchParams({ gid: String(ref.gid), token: ref.token }).toString();
      const response = await this.#request(url.toString(), site);
      const html = await readResponseText(response, site);
      if (isLoginPage(html)) throw authRejected("E-Hentai archive credentials expired or were rejected", site, "archive");
      return parseArchiveOptions(html, site);
    });
  }

  async lookupTagDefinition(tag: string): Promise<TagDefinitionResult> {
    const normalized = tag.trim();
    if (!normalized || normalized.length > 100 || /[\x00-\x1f\x7f]/.test(normalized)) {
      throw new Error("Tag name must contain 1-100 printable characters");
    }
    const url = tagDefinitionUrl(normalized);
    return this.#cached(tagDefinitionCacheKey(normalized), this.#longCacheTtlMs, () => this.#pageLimiter.run(async () => {
      const response = await this.#request(url, "e-hentai");
      return parseTagDefinition(await readResponseText(response, "e-hentai"), url);
    }));
  }

  async searchTranslatedTags(query: string, limit = 20): Promise<TagTranslationSearchResult> {
    const database = await this.#cached<TagTranslationDatabase>(
      "tag-translation-database",
      TAG_TRANSLATION_CACHE_TTL_MS,
      async () => {
        const response = await this.#request(TAG_TRANSLATION_DATABASE_URL, "e-hentai", {
          headers: { accept: "application/json" },
        });
        const text = await readTextWithLimit(
          response,
          TAG_TRANSLATION_MAX_BYTES,
          "EhTagTranslation database response",
          "e-hentai",
        );
        let value: unknown;
        try {
          value = JSON.parse(text);
        } catch (error) {
          throw new Error("EhTagTranslation database returned malformed JSON", { cause: error });
        }
        return parseTagTranslationDatabase(value);
      },
    );
    return searchTranslatedTags(database, query, limit);
  }

  async checkAccess(site: EhSite = "e-hentai"): Promise<AccessDiagnostics> {
    const credentialsProvided = Boolean(this.#cookies?.memberId && this.#cookies.passHash && (site === "e-hentai" || this.#cookies.igneous));
    const probeUrl = credentialsProvided
      ? `https://${site === "exhentai" ? "exhentai.org" : "e-hentai.org"}/favorites.php`
      : `https://${site === "exhentai" ? "exhentai.org" : "e-hentai.org"}/`;
    let status: number | null = null;
    try {
      const response = await this.#pageLimiter.run(() => this.#request(probeUrl, site));
      status = response.status;
      const html = await readResponseText(response, site);
      assertNotChallengePage(html, site);
      const verified = credentialsProvided && isFavoritesPage(html);
      return {
        site,
        reachable: true,
        credentialsProvided,
        authenticated: credentialsProvided ? (verified ? true : null) : false,
        cloudflareChallenge: false,
        status,
        message: !credentialsProvided
          ? "Public access available; no credentials provided"
          : verified
            ? "Authenticated access verified through favorites"
            : "Could not verify authentication: unrecognized favorites page",
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A local credential check can fail before any request. Only an observed
      // HTTP response establishes reachability, even if its body is unusable.
      const failure = error instanceof EhError ? error : undefined;
      status = failure?.status ?? status;
      const loginPage = failure?.code === "AUTH_REJECTED" && failure.stage === "html-parser";
      return {
        site,
        reachable: status === null ? null : true,
        credentialsProvided,
        authenticated: !credentialsProvided || loginPage || status === 401 ? false : null,
        cloudflareChallenge: failure?.code === "CLOUDFLARE_CHALLENGE",
        status,
        message,
      };
    }
  }

  async getGalleryChain(ref: GalleryRef, site: EhSite = "e-hentai"): Promise<GalleryMetadata[]> {
    const root = (await this.getGalleryMetadata([ref], site))[0];
    if (!root) throw new Error(`Gallery chain lookup returned no entry for gid ${ref.gid}`);
    if (root.error) throw new Error(`Gallery chain lookup failed for gid ${ref.gid}: ${root.error}`);
    const candidates = new Map<number, GalleryRef>();

    const detail = await this.getGalleryDetail(ref, site);
    addGalleryCandidate(candidates, root.first_gid, root.first_key);
    if (detail.gallery.parent) addGalleryCandidate(candidates, detail.gallery.parent.gid, detail.gallery.parent.token);
    addGalleryCandidate(candidates, root.gid, root.token ?? ref.token);
    for (const version of detail.newerVersions) addGalleryCandidate(candidates, version.gid, version.token);
    // The detail page may list the current version first or carry a stale token.
    if (root.current_key && root.current_gid) {
      candidates.delete(Number(root.current_gid));
      addGalleryCandidate(candidates, root.current_gid, root.current_key);
    }
    return (await this.getGalleryMetadataBatch([...candidates.values()], site)).galleries;
  }

  async findLatestGalleryVersion(ref: GalleryRef, site: EhSite = "e-hentai"): Promise<GalleryMetadata> {
    const chain = await this.getGalleryChain(ref, site);
    const latest = chain.at(-1);
    if (!latest || latest.error || !latest.token) {
      throw new EhError("NOT_FOUND", latest?.error ?? `No current version found for gid ${ref.gid}`, {
        retryable: false, site, stage: "gallery-version",
      });
    }
    return latest;
  }

  async compareGalleryVersions(beforeRef: GalleryRef, afterRef: GalleryRef, site: EhSite = "e-hentai"): Promise<GalleryVersionComparison> {
    const sameGallery = beforeRef.gid === afterRef.gid && beforeRef.token.toLowerCase() === afterRef.token.toLowerCase();
    const metadata = (await this.getGalleryMetadataBatch(sameGallery ? [beforeRef] : [beforeRef, afterRef], site)).galleries;
    const before = metadata[0];
    const after = sameGallery ? before : metadata[1];
    if (!before || !after) throw new Error("Gallery version comparison returned incomplete metadata");
    if (before.error) throw new Error(`Before gallery metadata failed: ${before.error}`);
    if (after.error) throw new Error(`After gallery metadata failed: ${after.error}`);
    return { before, after, changes: compareGalleryMetadata(before, after) };
  }

  async getGalleryPages(ref: GalleryRef, site: EhSite = "e-hentai", previewPage = 0): Promise<GalleryPagesResult> {
    if (!Number.isInteger(previewPage) || previewPage < 0) throw new Error("Preview page must be a non-negative integer");
    return this.#cached(galleryPagesCacheKey(site, ref.gid, ref.token, previewPage), this.#longCacheTtlMs, () => this.#pageLimiter.run(async () => {
      const url = new URL(galleryUrl(ref, site));
      if (previewPage > 0) url.searchParams.set("p", String(previewPage));
      const response = await this.#request(url.toString(), site);
      return parseGalleryPages(await readResponseText(response, site), site);
    }));
  }

  async getAllGalleryPages(ref: GalleryRef, site: EhSite = "e-hentai", maxImages = 500): Promise<AllGalleryPagesResult> {
    if (!Number.isInteger(maxImages) || maxImages < 1) throw new Error("maxImages must be a positive integer");
    const first = await this.getGalleryPages(ref, site, 0);
    if (first.totalPages > maxImages) throw new Error(`Gallery has ${first.totalPages} images, which exceeds maxImages ${maxImages}`);
    return collectGalleryPages(first, site, index => this.getGalleryPages(ref, site, index));
  }

  async getImagePage(ref: PageRef, site: EhSite = "e-hentai"): Promise<ImagePageResult> {
    return this.#cached(imagePageCacheKey(site, ref.gid, ref.pageToken, ref.page), this.#shortCacheTtlMs, () => this.#pageLimiter.run(async () => {
      const response = await this.#request(pageUrl(ref, site), site);
      return parseImagePage(await readResponseText(response, site), site);
    }));
  }
}
