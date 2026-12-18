import * as m from "@shared/i18n/messages.generated";
import { Button } from "../design";
import { NoticeStrip } from "./NoticeStrip";
import { useShellStore } from "./store";

/**
 * Why Open browser opened nothing (docs/task-browser.md, "A browser you
 * open"): the policy, the computer's limit of task browsers, or a browser
 * that did not start, in the strip under the input until dismissed or the
 * next launch opens one.
 */
export function BrowserLaunchNotice({ width }: { width: string }) {
  const words = useShellStore((s) => s.browserLaunchNotice);
  if (!words) return null;
  return (
    <NoticeStrip width={width} data-browser-launch-notice="" role="status">
      <span style={{ flex: 1, fontSize: "var(--text-sm)", color: "var(--fg-2)" }}>{words}</span>
      <Button
        variant="ghost"
        size="sm"
        onClick={() => useShellStore.setState({ browserLaunchNotice: null })}
        style={{ flexShrink: 0 }}
      >
        {m.shellComposerNoticeDismiss()}
      </Button>
    </NoticeStrip>
  );
}
