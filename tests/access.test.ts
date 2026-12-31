import { describe, expect, it, vi } from "vitest";
import { EhClient } from "../src/client.js";

const login = '<html><title>E-Hentai.org Login</title><form name="ipb_login_form"></form></html>';

describe("account access", () => {
  it("fails before network access when ExHentai credentials are incomplete", async () => {
    const fetchMock = vi.fn();
    const client = new EhClient({
      fetch: fetchMock,
      cookies: { memberId: "42", passHash: "secret" },
    });

    await expect(client.search({ site: "exhentai", query: "test" }))
      .rejects.toMatchObject({
        code: "AUTH_REQUIRED",
        site: "exhentai",
        stage: "http-request",
      });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("classifies missing favorites credentials with site context", async () => {
    const client = new EhClient({ fetch: vi.fn() });

    await expect(client.searchFavorites({ site: "exhentai" })).rejects.toMatchObject({
      code: "AUTH_REQUIRED",
      retryable: false,
      site: "exhentai",
      stage: "favorites",
    });
  });

  it.each(["e-hentai", "exhentai"] as const)("reports expired favorites credentials on %s", async site => {
    const client = new EhClient({
      fetch: async () => new Response(login),
      cookies: { memberId: "42", passHash: "expired", igneous: site === "exhentai" ? "valid" : undefined },
    });
    await expect(client.searchFavorites(site === "e-hentai" ? {} : { site })).rejects.toMatchObject({
      code: "AUTH_REJECTED", retryable: false, site, stage: "favorites",
      message: expect.stringContaining("expired or were rejected"),
    });
  });

  it("leaves reachability unknown when missing credentials prevent an ExHentai probe", async () => {
    const fetch = vi.fn();
    const client = new EhClient({ fetch, pageIntervalMs: 0 });
    await expect(client.checkAccess("exhentai")).resolves.toMatchObject({
      site: "exhentai", reachable: null, authenticated: false,
      credentialsProvided: false, cloudflareChallenge: false, status: null,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns access diagnostics instead of throwing on network failure", async () => {
    const client = new EhClient({ fetch: vi.fn(async () => { throw new Error("offline"); }), pageIntervalMs: 0 });
    await expect(client.checkAccess("e-hentai")).resolves.toEqual(expect.objectContaining({
      site: "e-hentai",
      reachable: null,
      authenticated: false,
      cloudflareChallenge: false,
      message: "offline",
    }));
  });

  it.each([
    { name: "favorites title", html: "<title>Favorites</title>", authenticated: true, message: "verified" },
    { name: "empty favorites panel", html: '<div class="fp" onclick="openCategory(&quot;favorites.php?favcat=0&quot;)"></div>', authenticated: true },
    { name: "login", html: login, authenticated: false, message: "rejected" },
    { name: "maintenance", html: "<html>Maintenance</html>", authenticated: null },
    { name: "forbidden", html: "Forbidden", status: 403, authenticated: null },
    { name: "challenge", html: '<title>Just a moment...</title><div id="challenge-platform"></div>', challenge: true, authenticated: null },
  ])("diagnoses a $name response from the favorites endpoint", async ({
    html, status = 200, authenticated, message, challenge = false,
  }) => {
    const fetch = vi.fn(async (url: string | URL | Request) => new Response(html, { status }));
    const client = new EhClient({ cookies: { memberId: "42", passHash: "example" }, fetch });
    const result = await client.checkAccess("e-hentai");
    expect(String(fetch.mock.calls[0]?.[0])).toContain("favorites.php");
    expect(result).toMatchObject({
      site: "e-hentai", credentialsProvided: true, reachable: true,
      authenticated, status, cloudflareChallenge: challenge,
    });
    if (message) expect(result.message).toContain(message);
  });
});
