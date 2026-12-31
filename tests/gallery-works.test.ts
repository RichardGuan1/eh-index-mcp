import { describe, expect, it } from "vitest";
import { organizeGalleryWorks } from "../src/gallery-works.js";
import type { GalleryMetadata } from "../src/types.js";

const gallery = (overrides: Partial<GalleryMetadata> & Pick<GalleryMetadata, "gid" | "title">): GalleryMetadata => ({
  token: overrides.gid.toString(16).padStart(10, "0").slice(-10),
  category: "Doujinshi",
  posted: String(1_700_000_000 + overrides.gid),
  filecount: "50",
  rating: "4.50",
  tags: ["parody:kimi no na wa.", "group:syukurin"],
  ...overrides,
});

describe("gallery work organization", () => {
  it("keeps independent official chains separate from a same-title upload", () => {
    const rows = [
      gallery({ gid: 11, title: "Star Map", current_gid: "12", current_key: "000000000c" }),
      gallery({ gid: 12, title: "Star Map" }),
      gallery({ gid: 13, title: "Star Map", current_gid: "14", current_key: "000000000e" }),
      gallery({ gid: 14, title: "Star Map" }),
      gallery({ gid: 15, title: "Star Map" }),
    ];
    const result = organizeGalleryWorks(rows, "e-hentai");
    expect(result.uniqueWorkCount).toBe(3);
    const works = result.series.flatMap((series) => series.works);
    expect(works.map((work) => work.variants.map((v) => v.gid))).toEqual(expect.arrayContaining([[12, 11], [14, 13], [15]]));
    expect(works.find((work) => work.preferredGallery.gid === 15)?.groupingBasis).toBe("standalone");
    expect(organizeGalleryWorks([...rows].reverse(), "e-hentai")).toEqual(result);
  });

  it("reports confidence from the evidence for each match", () => {
    const result = organizeGalleryWorks([
      gallery({ gid: 21, title: "Early", tags: [], current_gid: "22", current_key: "0000000016" }),
      gallery({ gid: 22, title: "Current", tags: [] }),
      gallery({ gid: 23, title: "Map" }),
      gallery({ gid: 24, title: "Map [English]" }),
      gallery({ gid: 25, title: "Other" }),
    ], "e-hentai");
    const works = result.series.flatMap((series) => series.works);
    expect(works.map((work) => [work.groupingBasis, work.groupingConfidence])).toEqual(expect.arrayContaining([
      ["official-version-chain", "high"],
      ["normalized-title-and-creator", "medium"],
      ["standalone", "low"],
    ]));
  });

  it("uses the Japanese title for blank titles and skips untitled rows", () => {
    const result = organizeGalleryWorks([
      gallery({ gid: 31, title: "  ", title_jpn: "星図" }),
      gallery({ gid: 32, title: "", title_jpn: "星図" }),
      gallery({ gid: 33, title: "  ", title_jpn: " " }),
    ], "e-hentai");
    expect(result).toMatchObject({ galleryCount: 2, uniqueWorkCount: 1 });
    const work = result.series[0]?.works[0];
    expect(work?.title).toBe("星図");
    expect(work?.variants.map((variant) => variant.title)).toEqual(["星図", "星図"]);
  });

  it("reads installments before a translated title without borrowing its numbers", () => {
    const result = organizeGalleryWorks([
      gallery({ gid: 41, title: "Star Map ~Chapter 10~ | Atlas [English]" }),
      gallery({ gid: 42, title: "Star Map ~Chapter 2~ | Atlas ~Chapter 4~" }),
    ], "e-hentai");
    expect(result.series[0]?.works.map((work) => work.installment)).toEqual(["2", "10"]);
  });

  it("groups language variants without merging separate installments", () => {
    const metadata = [
      gallery({ gid: 101, title: "[Syukurin] Mitsuha ~Chapter 10~ (Kimi no Na wa.) [Digital]", tags: ["parody:kimi no na wa.", "group:syukurin"] }),
      gallery({ gid: 102, title: "[Syukurin] Mitsuha ~Chapter 10~ (Kimi no Na wa.) [Chinese] [Digital]", tags: ["parody:kimi no na wa.", "group:syukurin", "language:chinese", "language:translated"] }),
      gallery({ gid: 103, title: "[Syukurin] Mitsuha ~Chapter 10~ (Kimi no Na wa.) [English] [Digital]", tags: ["parody:kimi no na wa.", "group:syukurin", "language:english", "language:translated"] }),
      gallery({ gid: 104, title: "[Syukurin] Mitsuha ~Chapter 9~ (Kimi no Na wa.) [Digital]" }),
      gallery({ gid: 105, title: "[Kashikomura] Chapter Hime Mitsuha (Kimi no Na wa.)", tags: ["parody:kimi no na wa.", "group:kashikomura"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ galleryCount: 5, uniqueWorkCount: 3, seriesCount: 2 });
    const syukurin = result.series.find((series) => series.creators.includes("group:syukurin"));
    expect(syukurin?.works).toHaveLength(2);
    expect(syukurin?.works.map((work) => work.installment)).toEqual(["9", "10"]);
    expect(syukurin?.works.find((work) => work.installment === "10")?.variants).toHaveLength(3);
    expect(syukurin?.works.find((work) => work.installment === "10")?.variants.every((variant) => variant.site === "e-hentai")).toBe(true);
    expect(syukurin?.works.find((work) => work.installment === "10")?.availableLanguages).toEqual(["chinese", "english"]);
    expect(syukurin?.works.find((work) => work.installment === "10")?.groupingBasis).toBe("normalized-title-and-creator");
    expect(syukurin?.works.find((work) => work.installment === "10")?.groupingExplanation)
      .toContain("normalized title and shared creator");

    const kashikomura = result.series.find((series) => series.creators.includes("group:kashikomura"));
    expect(kashikomura?.works).toHaveLength(1);
  });

  it("ignores translator credit suffixes on translated variants", () => {
    const metadata = [
      gallery({ gid: 151, title: "[Syukurin] Mitsuha ~Chapter 10~ (Kimi no Na wa.) [Digital]" }),
      gallery({
        gid: 152,
        title: "[Syukurin] Mitsuha ~Chapter 10~ (Kimi no Na wa.) [Chinese] [Example Team] [Digital]",
        tags: ["parody:kimi no na wa.", "group:syukurin", "language:chinese", "language:translated"],
      }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result.uniqueWorkCount).toBe(1);
    expect(result.series[0]?.works[0]?.availableLanguages).toEqual(["chinese"]);
  });

  it("groups numbered installments when a different parody suffix follows the volume", () => {
    const metadata = [
      gallery({ gid: 171, title: "[Other Circle] Hero ~Chapter 1~ (Another Work)", tags: ["parody:another work", "group:other circle"] }),
      gallery({ gid: 172, title: "[Other Circle] Hero ~Chapter 2~ (Another Work)", tags: ["parody:another work", "group:other circle"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 2, seriesCount: 1 });
    expect(result.series[0]?.works.map((work) => work.installment)).toEqual(["1", "2"]);
  });

  it("groups arbitrary structural suffixes without interpreting their words", () => {
    const metadata = [
      gallery({ gid: 173, title: "[Other Circle] Main Story ~Branch Alpha~ (Another Work)", tags: ["parody:another work", "group:other circle"] }),
      gallery({ gid: 174, title: "[Other Circle] Main Story ~Branch Beta~ (Another Work)", tags: ["parody:another work", "group:other circle"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 2, seriesCount: 1 });
    expect(result.series[0]?.title).toBe("Main Story");
  });

  it("keeps identical extracted titles separate across unrelated creators", () => {
    const metadata = [
      gallery({ gid: 175, title: "[Circle One] Main Story ~Branch Alpha~ (Another Work)", tags: ["parody:another work", "group:circle one"] }),
      gallery({ gid: 176, title: "[Circle Two] Main Story ~Branch Beta~ (Another Work)", tags: ["parody:another work", "group:circle two"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 2, seriesCount: 2 });
  });

  it("ignores event prefixes when grouping installments into a series", () => {
    const metadata = [
      gallery({ gid: 181, title: "(C94) [Syukurin] Mitsuha ~Chapter 5~ (Kimi no Na wa.)", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin"] }),
      gallery({ gid: 182, title: "(C97) [Syukurin] Mitsuha ~Chapter 7~ (Kimi no Na wa.)", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 2, seriesCount: 1 });
    expect(result.series[0]?.works.map((work) => work.installment)).toEqual(["5", "7"]);
  });

  it("treats artist-only and matching artist-group tags as the same creator", () => {
    const metadata = [
      gallery({ gid: 191, title: "[Syukurin] Mitsuha ~Chapter 9~ (Kimi no Na wa.)", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin"] }),
      gallery({ gid: 192, title: "[Syukurin] Mitsuha ~Chapter 9~ (Kimi no Na wa.) [Chinese]", tags: ["parody:kimi no na wa.", "artist:syukurin", "language:chinese", "language:translated"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 1, seriesCount: 1 });
    expect(result.series[0]?.works[0]).toMatchObject({
      creators: ["artist:syukurin", "group:syukurin"],
      variants: expect.any(Array),
    });
    expect(result.series[0]?.works[0]?.variants).toHaveLength(2);
  });

  it("joins existing series when a later installment credits both creators", () => {
    const result = organizeGalleryWorks([
      gallery({ gid: 310, title: "Star Map ~Chapter 1~", tags: ["artist:alice"] }),
      gallery({ gid: 311, title: "Star Map ~Chapter 2~", tags: ["artist:bob", "group:orbit"] }),
      gallery({ gid: 312, title: "Star Map ~Chapter 3~", tags: ["artist:alice", "artist:bob"] }),
      gallery({ gid: 313, title: "Star Map ~Chapter 4~", tags: ["group:orbit"] }),
      gallery({ gid: 314, title: "Star Map ~Chapter 5~", tags: ["artist:carol"] }),
    ], "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 5, seriesCount: 2 });
    const shared = result.series.find((series) => series.creators.includes("artist:alice"));
    expect(shared?.creators).toEqual(["artist:alice", "artist:bob", "group:orbit"]);
    expect(shared?.works.map((work) => work.installment)).toEqual(["1", "2", "3", "4"]);
  });

  it("groups separate installments when their creator tag sets overlap", () => {
    const metadata = [
      gallery({ gid: 193, title: "[Syukurin] Mitsuha ~Chapter 9~ (Kimi no Na wa.)", tags: ["parody:kimi no na wa.", "artist:syukurin"] }),
      gallery({ gid: 194, title: "[Syukurin] Mitsuha ~Chapter 10~ (Kimi no Na wa.)", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 2, seriesCount: 1 });
    expect(result.series[0]?.creators).toEqual(["artist:syukurin", "group:syukurin"]);
    expect(result.series[0]?.works.map((work) => work.installment)).toEqual(["9", "10"]);
  });

  it("ignores a translated title appended after a pipe", () => {
    const metadata = [
      gallery({ gid: 195, title: "[Syukurin] Mitsuha ~Chapter~ Soushuuhen III", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin"] }),
      gallery({ gid: 196, title: "[Syukurin] Mitsuha ~Chapter~ Soushuuhen III | 미츠하 챕터 총집편", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin", "language:korean", "language:translated"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 1, seriesCount: 1 });
    expect(result.series[0]?.works[0]?.availableLanguages).toEqual(["korean"]);
    expect(result.series[0]?.works[0]?.variants).toHaveLength(2);
  });

  it("merges the same installment across event and letter-digit spacing variants", () => {
    const metadata = [
      gallery({ gid: 197, title: "(COMIC1☆13) [Syukurin] Mitsuha ~Chapter 4~ (Kimi no Na wa.)", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin"] }),
      gallery({ gid: 198, title: "(COMIC1☆13) [Syukurin] Mitsuha ~Chapter4~ (Kimi no Na wa.) [English]", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin", "language:english", "language:translated"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 1, seriesCount: 1 });
    expect(result.series[0]?.works[0]?.installment).toBe("4");
    expect(result.series[0]?.works[0]?.variants).toHaveLength(2);
  });

  it("ignores a trailing parody qualifier when metadata confirms the same parody", () => {
    const metadata = [
      gallery({ gid: 199, title: "(C102) [Syukurin] Mitsuha ~Chapter~ Soushuuhen III (Kimi no Na wa.)", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin"] }),
      gallery({ gid: 200, title: "(C102) [Syukurin] Mitsuha ~Chapter~ Soushuuhen III | 미츠하 챕터 총집편 3 [Korean]", tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin", "language:korean", "language:translated"] }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result).toMatchObject({ uniqueWorkCount: 1, seriesCount: 1 });
    expect(result.series[0]?.works[0]?.variants).toHaveLength(2);
  });

  it("prefers official current-version links over title similarity", () => {
    const metadata = [
      gallery({
        gid: 201,
        title: "[Syukurin] Mitsuha ~Chapter 8~ sample (Kimi no Na wa.)",
        current_gid: "202",
        current_key: "00000000ca",
        tags: ["parody:kimi no na wa.", "artist:syukurin", "group:syukurin"],
      }),
      gallery({
        gid: 202,
        token: "00000000ca",
        title: "[Syukurin] Mitsuha ~Chapter 8~ (Kimi no Na wa.) [Digital]",
        tags: ["parody:kimi no na wa.", "artist:syukurin"],
      }),
    ];

    const result = organizeGalleryWorks(metadata, "e-hentai");

    expect(result.uniqueWorkCount).toBe(1);
    expect(result.series[0]?.works[0]?.variants).toHaveLength(2);
    expect(result.series[0]?.works[0]?.creators).toEqual(["artist:syukurin", "group:syukurin"]);
    expect(result.series[0]?.works[0]?.preferredGallery.gid).toBe(202);
    expect(result.series[0]?.works[0]?.groupingBasis).toBe("official-version-chain");
    expect(result.series[0]?.works[0]?.groupingExplanation).toContain("official current-version links");
  });

  it("reports standalone when no official chain or creator-backed match exists", () => {
    const result = organizeGalleryWorks([
      gallery({ gid: 203, title: "Unrelated upload", tags: [] }),
    ], "e-hentai");

    expect(result.series[0]?.works[0]).toMatchObject({
      groupingBasis: "standalone",
      groupingExplanation: "Kept as a standalone work because no official version chain or creator-backed title match was found.",
    });
  });

  it("keeps heuristic grouping deterministic when a creator bridges two candidates", () => {
    const first = gallery({ gid: 301, title: "[Circle X] Shared Work", tags: ["group:circle x"] });
    const second = gallery({ gid: 302, title: "[Circle Y] Shared Work", tags: ["group:circle y"] });
    const bridge = gallery({ gid: 303, title: "[Circle XY] Shared Work", tags: ["group:circle x", "group:circle y"] });

    const forward = organizeGalleryWorks([first, second, bridge], "e-hentai");
    const reverse = organizeGalleryWorks([bridge, second, first], "e-hentai");

    expect(reverse).toEqual(forward);
    expect(forward.uniqueWorkCount).toBe(1);
  });
});

it.each([
  ["Atlas (Persona 5)", null],
  ["Atlas [English Translation 2023]", null],
  ["Atlas ~Chapter 2~ (Persona 5) [English Translation 2023]", "2"],
  ["Atlas ~Chapter 1.5 + 2~ | Atlas [English]", "1.5+2"],
])("reads installments without borrowing numbers from credits in %s", (title, installment) => {
  const result = organizeGalleryWorks([
    gallery({ gid: 1, title, tags: ["parody:persona 5", "artist:circle"] }),
  ], "e-hentai");
  expect(result.series[0]?.works[0]?.installment).toBe(installment);
});
