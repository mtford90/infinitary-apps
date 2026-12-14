// A browser the captain opened offers Use my sign-in and Keep my sign-in at
// the page's site only where its engine can carry a sign-in
// (docs/task-browser.md, "A browser you open"): an installed browser drawing
// the page offers neither. The bug it guards: Keep my sign-in drawn over an
// installed browser's page, whose press only answered with a retry message.

import type { TaskBrowserFact } from "@shared/taskBrowser";
import { ElementType, parseDocument } from "htmlparser2";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { TaskBrowserLaunchedSignIns } from "./TaskBrowserLaunchedSignIns";

type Node = {
  type: string;
  data?: string;
  attribs?: Record<string, string>;
  children?: Node[];
};

/** Each sign-in choice drawn, by its `data-browser-launched-sign-in`, with its words. */
function choices(fact: TaskBrowserFact): Record<string, string> {
  const html = renderToStaticMarkup(
    <TaskBrowserLaunchedSignIns fact={fact} signingIn={null} onSignIn={() => {}} />,
  );
  const textOf = (node: Node): string =>
    node.type === ElementType.Text ? (node.data ?? "") : (node.children ?? []).map(textOf).join("");
  const found: Record<string, string> = {};
  const walk = (node: Node) => {
    const choice = node.attribs?.["data-browser-launched-sign-in"];
    if (node.type === ElementType.Tag && choice) found[choice] = textOf(node);
    for (const child of node.children ?? []) walk(child);
  };
  walk(parseDocument(html) as unknown as Node);
  return found;
}

/** A bank's account page in a browser the captain opened, where this computer keeps the bank's sign-in. */
const ACCOUNT: TaskBrowserFact = {
  state: "open",
  site: "online.bank.example",
  url: "https://online.bank.example/accounts",
  title: "Accounts",
  offer: { site: "bank.example", savedAt: 1_000 },
};

describe("a browser the captain opened, at a website's page", () => {
  it("offers Use my sign-in and Keep my sign-in where the built-in engine draws it", () => {
    const drawn = choices({ ...ACCOUNT, carries: true });
    expect(Object.keys(drawn).sort()).toEqual(["keep", "use"]);
    expect(drawn.use).toContain("Use my sign-in at bank.example");
    expect(drawn.keep).toContain("Keep my sign-in at online.bank.example");
  });

  it("offers neither where an installed browser draws it", () => {
    expect(choices(ACCOUNT)).toEqual({});
  });
});
