import { isRexSessionHref, isSafeCardHref } from "@shared/linkify";

/**
 * Allowlist for renderer-initiated shell.openExternal (card links, auth).
 * Broader than the window-open github host list: any https, plus http
 * loopback. javascript:, file:, and other schemes stay closed.
 */
export function isAllowedOpenExternalUrl(value: string): boolean {
  return isSafeCardHref(value);
}

/** Card links also allow trusted http origins and exact Rex session joins. */
export function isAllowedCardLinkUrl(value: string, trusted: readonly string[]): boolean {
  return isSafeCardHref(value, trusted) || isRexSessionHref(value);
}
