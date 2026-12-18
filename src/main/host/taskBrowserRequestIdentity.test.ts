import { describe, expect, it } from "vitest";
import { googleSignInHeaders } from "./taskBrowserRequestIdentity";

const chrome =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";
const electron =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Infinitary/0.8.17 Chrome/150.0.0.0 Electron/43.8.13 Safari/537.36";
const google = "https://accounts.google.com/v3/signin/identifier";
const youtube = "https://accounts.youtube.com/accounts/SetSID";
const asset = "https://www.gstatic.com/_/mss/boq-identity/_/js/k=identity";

// INFI-53: use Electron's own identity for Google sign-in without changing other sites.
describe("the built-in browser's Google sign-in request identity", () => {
  it.each([google, youtube])("sends Electron's user agent to %s", (url) => {
    const headers = googleSignInHeaders(
      { url, referrer: "", resourceType: "mainFrame", requestHeaders: { "user-agent": chrome } },
      electron,
    );
    expect(headers).toEqual({ "User-Agent": electron });
  });

  it.each([google, youtube])("keeps that identity for a subresource referred by %s", (referrer) => {
    const headers = googleSignInHeaders(
      {
        url: asset,
        referrer,
        resourceType: "script",
        requestHeaders: { "User-Agent": chrome, Accept: "*/*", Referer: referrer },
      },
      electron,
    );
    expect(headers).toEqual({ "User-Agent": electron, Accept: "*/*", Referer: referrer });
  });

  it.each([
    { url: "https://mail.google.com/mail/u/0/", referrer: google, resourceType: "mainFrame" },
    { url: "https://accounts.google.com.example.org/", referrer: "", resourceType: "mainFrame" },
    { url: "https://accounts.google.com@example.org/", referrer: "", resourceType: "mainFrame" },
    { url: asset, referrer: "https://www.youtube.com/", resourceType: "script" },
  ] as const)("leaves headers as sent for $url from $referrer", (request) => {
    expect(
      googleSignInHeaders({ ...request, requestHeaders: { "User-Agent": chrome } }, electron),
    ).toBeUndefined();
  });
});
