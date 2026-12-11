import { TRUSTED_ORIGIN_WORDS } from "@shared/trustedOrigins";
import { useState } from "react";
import { useTrustedOrigins } from "../app/trustedOriginsState";
import { PrivateSitesSectionView } from "./PrivateSitesSection";

/**
 * The http addresses card links may open on this computer (docs/ui-plugins.md,
 * "Trusted addresses"), in Settings › General: this computer's own list,
 * whichever first mate the window follows.
 */
export function TrustedOriginsSection() {
  const origins = useTrustedOrigins();
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const close = () => {
    setAdding(false);
    setDraft("");
    setError(null);
  };
  const change = async (entry: string, run: () => Promise<void>) => {
    setBusy(entry);
    setError(null);
    try {
      await run();
    } catch {
      setError(TRUSTED_ORIGIN_WORDS.failed);
    } finally {
      setBusy(null);
    }
  };
  return (
    <PrivateSitesSectionView
      words={TRUSTED_ORIGIN_WORDS}
      view={{ available: true, sites: [...origins] }}
      adding={adding}
      draft={draft}
      busy={busy}
      error={error}
      onOpen={() => {
        setError(null);
        setAdding(true);
      }}
      onCancel={close}
      onDraft={(value) => {
        setDraft(value);
        setError(null);
      }}
      onAdd={() => {
        const entry = draft.trim();
        void change(entry, async () => {
          const result = await window.infinitary.app.addTrustedOrigin(entry);
          if (result.ok) close();
          else setError(TRUSTED_ORIGIN_WORDS.refused);
        });
      }}
      onRemove={(origin) =>
        void change(origin, async () => {
          await window.infinitary.app.removeTrustedOrigin(origin);
        })
      }
    />
  );
}
