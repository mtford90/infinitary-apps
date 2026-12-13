import { EventEmitter } from "node:events";
import type { WebContents } from "electron";
import { expect, it } from "vitest";
import { type BrowserPolicy, guardNavigations } from "./pagePolicy";

// Intent: a task page's browser decides every address its pages reach (docs/task-browser.md, "A
// page on a refused address"); the review of INFI-81 asked that a live page in the window refuses
// an address off the web the way a task page does, for a main frame, a frame and a redirect alike,
// and that a policy that throws refuses; its second review asked that a redirect tell its policy
// whether it moves the page or one of its frames.

type Navigation = { url: string; isMainFrame: boolean; preventDefault: () => void };

function guarded(allow: BrowserPolicy) {
  const contents = new EventEmitter();
  guardNavigations(contents as unknown as WebContents, allow);
  const refuses = (event: string, url: string, isMainFrame = true): boolean => {
    let prevented = false;
    const navigation: Navigation = {
      url,
      isMainFrame,
      preventDefault: () => {
        prevented = true;
      },
    };
    contents.emit(event, navigation);
    return prevented;
  };
  return { refuses };
}

const onlyExample: BrowserPolicy = ({ url }) => new URL(url).hostname === "example.com";

it("refuses an address off the web the browser's policy refuses, in a main frame, a frame or a redirect", () => {
  const { refuses } = guarded(onlyExample);
  expect(refuses("will-navigate", "file:///etc/hosts")).toBe(true);
  expect(refuses("will-frame-navigate", "file:///etc/hosts", false)).toBe(true);
  expect(refuses("will-redirect", "chrome://settings/")).toBe(true);
});

it("leaves a web address to its request, which the browser's policy judges", () => {
  const { refuses } = guarded(onlyExample);
  expect(refuses("will-navigate", "https://elsewhere.test/")).toBe(false);
  expect(refuses("will-redirect", "http://elsewhere.test/")).toBe(false);
});

it("refuses an address off the web when the browser's policy throws", () => {
  const { refuses } = guarded(() => {
    throw new Error("the policy's site list is gone");
  });
  expect(refuses("will-navigate", "data:text/html,<p>hi</p>")).toBe(true);
  expect(refuses("will-frame-navigate", "about:srcdoc", false)).toBe(true);
});

it("tells the browser's policy whether a redirect moves the page or one of its frames", () => {
  const { refuses } = guarded(({ topLevel }) => !topLevel);
  expect(refuses("will-redirect", "data:text/html,<p>hi</p>", false)).toBe(false);
  expect(refuses("will-redirect", "data:text/html,<p>hi</p>", true)).toBe(true);
});
