import type { TaskBrowserFact } from "@shared/taskBrowser";
import { describe, expect, it } from "vitest";
import { withOwnTitle } from "./ownBrowserTitle";

/**
 * The captain's choice on giving a page to a crewmate: the task's shared
 * reads name the given page by its site and its address without query or
 * fragment, while the window that gave it keeps its full title and address
 * (docs/task-browser.md, "Giving a page to a crewmate").
 */

const OWN = {
  page: 1,
  title: "Order 4471 for Robin Ash",
  url: "https://shop.example/orders?tab=shipping",
};
const open = (
  over: Partial<Extract<TaskBrowserFact, { state: "open" }>> = {},
): TaskBrowserFact => ({
  state: "open",
  site: "shop.example",
  url: "https://shop.example/orders",
  title: "shop.example",
  session: "run-1",
  generation: 2,
  ...over,
});

describe("the given page's own title and address in the window that gave it", () => {
  it("names the page by its own title and address where the shared read names its site", () => {
    expect(withOwnTitle(open(), OWN)).toMatchObject({ title: OWN.title, url: OWN.url });
  });

  it("keeps the shared read without its own page, and once the page reads another title", () => {
    expect(withOwnTitle(open(), null)).toMatchObject({
      title: "shop.example",
      url: "https://shop.example/orders",
    });
    const tracking = open({ title: "Tracking", url: "https://shop.example/track" });
    expect(withOwnTitle(tracking, OWN)).toEqual(tracking);
  });

  it("names the given page among several by its own title, and takes its address only while it is the current one", () => {
    const pages = [
      { site: "shop.example", title: "shop.example" },
      { site: "shop.example", title: "Tracking" },
    ];
    const onTracking = open({
      page: 2,
      title: "Tracking",
      url: "https://shop.example/track",
      pages,
    });
    expect(withOwnTitle(onTracking, OWN)).toMatchObject({
      title: "Tracking",
      url: "https://shop.example/track",
      pages: [
        { site: "shop.example", title: OWN.title },
        { site: "shop.example", title: "Tracking" },
      ],
    });
    expect(withOwnTitle(open({ page: 1, pages }), OWN)).toMatchObject({
      title: OWN.title,
      url: OWN.url,
    });
    // A page at the given page's place that already reads another title is another document.
    expect(withOwnTitle(open({ page: 2, pages }), { ...OWN, page: 2 })).toMatchObject({ pages });
  });
});
