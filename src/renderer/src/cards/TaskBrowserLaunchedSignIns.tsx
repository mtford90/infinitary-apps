import * as m from "@shared/i18n/messages.generated";
import type { TaskBrowserFact } from "@shared/taskBrowser";
import { Button } from "../design";

/**
 * The captain's sign-in choices in a browser they opened, at the page's site
 * (docs/task-browser.md, "A browser you open"): Use my sign-in where this
 * computer keeps one there, and Keep my sign-in. Neither shows on a page that
 * is not a website's, once the page runs on kept sign-ins or keeps one, or
 * where the engine drawing it cannot carry a sign-in, as an installed
 * browser cannot (`carries`), whose turn would refuse them.
 */
export function TaskBrowserLaunchedSignIns({
  fact,
  signingIn,
  onSignIn,
}: {
  fact: TaskBrowserFact;
  /** The choice the captain pressed, while its turn runs. */
  signingIn: "use" | "keep" | null;
  onSignIn: (choice: "use" | "keep") => void;
}) {
  if (fact.state !== "open" || !fact.carries || fact.kept || fact.keeping) return null;
  if (!/^https?:/i.test(fact.url) || fact.site === "") return null;
  const useSite = fact.offer?.site;
  return (
    <>
      {useSite && (
        <Button
          variant="secondary"
          size="sm"
          pending={signingIn === "use"}
          data-browser-launched-sign-in="use"
          onClick={() => onSignIn("use")}
          style={{ flexShrink: 0 }}
        >
          {m.cardBrowserLaunchUse({ site: useSite })}
        </Button>
      )}
      <Button
        variant={useSite ? "ghost" : "secondary"}
        size="sm"
        pending={signingIn === "keep"}
        note={m.cardBrowserLaunchKeepHint()}
        data-browser-launched-sign-in="keep"
        onClick={() => onSignIn("keep")}
        style={{ flexShrink: 0 }}
      >
        {m.cardBrowserLaunchKeep({ site: fact.site })}
      </Button>
    </>
  );
}
