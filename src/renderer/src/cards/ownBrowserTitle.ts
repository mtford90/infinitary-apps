import type { BrowserOwnPage, TaskBrowserFact } from "@shared/taskBrowser";
import { useEffect, useMemo, useState } from "react";
import { gaveHere } from "../app/browserLaunch";

/**
 * The task's browser as the window that gave its page to a crewmate shows
 * it (docs/task-browser.md, "Giving a page to a crewmate"): that page keeps
 * its own title, and its own address while it is the current page, here,
 * while every other reader of the task names its site and its address
 * without query or fragment. Only a page that still reads as its site takes
 * them, so an answer that arrives after the page showed another document
 * changes nothing.
 */
export function withOwnTitle(
  browser: TaskBrowserFact | undefined,
  own: BrowserOwnPage | null,
): TaskBrowserFact | undefined {
  if (!own || browser?.state !== "open") return browser;
  const ownCurrent = { title: own.title, url: own.url };
  const pages = browser.pages;
  if (!pages || pages.length < 2) {
    return own.page === 1 && browser.title === browser.site
      ? { ...browser, ...ownCurrent }
      : browser;
  }
  const given = pages[own.page - 1];
  if (!given || given.title !== given.site) return browser;
  return {
    ...browser,
    pages: pages.map((page, index) =>
      index === own.page - 1 ? { ...page, title: own.title } : page,
    ),
    ...((browser.page ?? 1) === own.page ? ownCurrent : {}),
  };
}

/** `withOwnTitle`, read again each time the task's browser changes, in the window that gave the page alone. */
export function useOwnTitle(
  taskId: string,
  browser: TaskBrowserFact | undefined,
): TaskBrowserFact | undefined {
  const [own, setOwn] = useState<BrowserOwnPage | null>(null);
  const gave = gaveHere(taskId);
  const open = browser?.state === "open";
  useEffect(() => {
    if (!gave || !open || browser === undefined) {
      setOwn(null);
      return;
    }
    let live = true;
    void window.infinitary.browser
      .ownTitle(taskId)
      .then((page) => {
        if (live) setOwn(page);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [taskId, gave, open, browser]);
  return useMemo(() => withOwnTitle(browser, own), [browser, own]);
}
