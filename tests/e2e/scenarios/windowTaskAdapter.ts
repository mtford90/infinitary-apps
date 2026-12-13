import type { ScriptedCall } from "../../helpers/scriptedCalls";
import { browser, knownRefOf, lookingAgain, toolAnswers } from "../browserScript";
import type { Scenario } from "../mockProvider";
import { calledTool, providerMessages } from "../providerRequest";

export const WINDOW_ADAPTER_MARKER = "inspect statement at ";
export const WINDOW_ADAPTER_ORDINARY = " hidden";
export const WINDOW_ADAPTER_IDENTITY = " check request identity";
export const WINDOW_ADAPTER_LOST = " then disconnect";
export const WINDOW_ADAPTER_REPORT = "The statement browser answered:";
export const WINDOW_ADAPTER_PICTURE = "statement-receipt";
export const WINDOW_ADAPTER_PROJECT = "Ledger";
export const WINDOW_ADAPTER_ATTACHMENT = "statement.csv";

/** Reads the browser's actual answers; the journey releases selection once the background owns the guest. */
export const windowTaskAdapter: Scenario =
  () =>
  ({ body, isFirstmate, wantsStream }) => {
    if (isFirstmate || !wantsStream || !body.includes(WINDOW_ADAPTER_MARKER)) return undefined;
    if (calledTool(body, "report")) return { text: "done" };
    let atPopup = false;
    const step = lookingAgain(body, (current): ScriptedCall[] | undefined => {
      const url = current.match(/inspect statement at (http:\/\/127\.0\.0\.1:\d+\/)/)?.[1];
      if (!url) return;
      const seen = toolAnswers(providerMessages(current));
      const report = (): ScriptedCall[] => [
        { name: "report", args: { text: `${WINDOW_ADAPTER_REPORT}\n${seen.join("\n\n")}` } },
      ];
      switch (seen.length) {
        case 0:
          return [browser("open", url)];
        case 1: {
          if (current.includes(WINDOW_ADAPTER_IDENTITY)) {
            const ref = knownRefOf(seen, "link", "Open statement sign-in fixture");
            return ref ? [browser("click", `@${ref}`)] : report();
          }
          if (current.includes(WINDOW_ADAPTER_LOST)) return [browser("open", `${url}pending`)];
          if (current.includes(WINDOW_ADAPTER_ORDINARY)) {
            const ref = knownRefOf(seen, "button", "Open blank statement");
            return ref ? [browser("click", `@${ref}`)] : report();
          }
          const ref = knownRefOf(seen, "link", "Download statement");
          return ref ? [browser("click", `@${ref}`)] : report();
        }
        case 2: {
          if (
            current.includes(WINDOW_ADAPTER_ORDINARY) ||
            current.includes(WINDOW_ADAPTER_LOST) ||
            current.includes(WINDOW_ADAPTER_IDENTITY)
          )
            return report();
          const ref = knownRefOf(seen, "button", "Preview statement");
          return ref ? [browser("click", `@${ref}`)] : report();
        }
        case 3:
          atPopup = true;
          return [browser("selectpage", 2)];
        case 4:
          return [browser("reload")];
        case 5:
          return [browser("screenshot", WINDOW_ADAPTER_PICTURE)];
        case 6: {
          const ref = knownRefOf(seen, "button", "Choose statement file");
          return ref ? [browser("click", `@${ref}`)] : report();
        }
        case 7:
          return [browser("upload", WINDOW_ADAPTER_ATTACHMENT)];
        case 8:
          return report();
        default:
          return undefined;
      }
    });
    if (atPopup && step) return { threadHeld: step };
    return step ? { calls: step } : { text: "done" };
  };
