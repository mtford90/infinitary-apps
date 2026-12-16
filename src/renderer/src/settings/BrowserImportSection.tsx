import {
  BROWSER_IMPORT_SOURCES,
  type BrowserImportAnswer,
  type BrowserImportBatch,
  type BrowserImportCategory,
  type BrowserImportPreview,
  type BrowserImportRefusal,
  type BrowserImportSource,
  type BrowserImportsView,
  categorySupport,
  IMPORTABLE,
  type ImportableCategory,
} from "@shared/browserImports";
import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { type RefObject, useCallback, useEffect, useId, useRef, useState } from "react";
import { useShellStore } from "../app/store";
import { Button } from "../design";
import { focusWithRing } from "../design/focus";
import { isView } from "../devices/viewWords";
import "./browserImport.css";
import "./forges.css";
import "./integrations.css";
import { SECTION_GAP, SectionLabel } from "./settingRows";

/**
 * Import from another browser (docs/task-browser.md, "Imported bookmarks and
 * history"; the design skill's `components/cards/TaskBrowser`, "Imported
 * bookmarks and history"): the captain names the browser, chooses its export
 * file, reads what an import would add with nothing ticked, ticks what to
 * bring and imports it. Each import is listed with Remove, and Remove all
 * empties the store. Shown only in this computer's own window where it keeps
 * task browsers: a paired view is refused the channels, and the entries
 * become this window's address suggestions alone.
 */

// i18n-exempt: the browsers' own product names
const SOURCE_NAMES: Record<Exclude<BrowserImportSource, "other">, string> = {
  safari: "Safari",
  chrome: "Chrome",
  edge: "Edge",
  firefox: "Firefox",
  zen: "Zen",
};

function sourceName(source: BrowserImportSource): string {
  return source === "other" ? m.settingsBrowserImportSourceOther() : SOURCE_NAMES[source];
}

function categoryName(category: BrowserImportCategory): string {
  switch (category) {
    case "bookmarks":
      return m.settingsBrowserImportBookmarks();
    case "history":
      return m.settingsBrowserImportHistory();
    case "cookies":
      return m.settingsBrowserImportCookies();
    case "extensions":
      return m.settingsBrowserImportExtensions();
  }
}

/** How to make the file each source's import reads, in that browser's own menu names. */
function howToExport(source: BrowserImportSource): string {
  switch (source) {
    case "safari":
      return m.settingsBrowserImportHowSafari();
    case "chrome":
      return m.settingsBrowserImportHowChrome();
    case "edge":
      return m.settingsBrowserImportHowEdge();
    case "firefox":
      return m.settingsBrowserImportHowFirefox();
    case "zen":
      return m.settingsBrowserImportHowZen();
    case "other":
      return m.settingsBrowserImportHowOther();
  }
}

/** Why a file gave no preview or an import wrote nothing; a cancel says nothing. */
function refusalWords(reason: BrowserImportRefusal): string | null {
  switch (reason) {
    case "unreadable":
      return m.settingsBrowserImportUnreadable();
    case "empty":
      return m.settingsBrowserImportEmpty();
    case "too-large":
      return m.settingsBrowserImportTooLarge();
    case "payment-cards":
      return m.settingsBrowserImportPaymentCards();
    case "not-safari":
      return m.settingsBrowserImportNotSafari();
    case "held":
      return m.settingsBrowserImportHeldLocked();
    case "gone":
      return m.settingsBrowserImportGone();
    case "full":
      return m.settingsBrowserImportFull();
    case "save-failed":
      return m.settingsBrowserImportSaveFailed();
    case "cancelled":
      return null;
  }
}

function supportWords(source: BrowserImportSource, category: BrowserImportCategory): string {
  switch (categorySupport(source, category)) {
    case "export":
      return m.settingsBrowserImportFromExport();
    case "no-export":
      return m.settingsBrowserImportNoExport({ browser: sourceName(source) });
    case "not-yet":
      return category === "cookies"
        ? m.settingsBrowserImportCookiesNotYet()
        : m.settingsBrowserImportNotYet();
  }
}

function countWords(counts: { adds: number; already: number; skipped: number }): string {
  return [
    m.settingsBrowserImportNew({ count: counts.adds }),
    counts.already > 0 ? m.settingsBrowserImportAlready({ count: counts.already }) : null,
    counts.skipped > 0 ? m.settingsBrowserImportSkipped({ count: counts.skipped }) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function batchWords(batch: BrowserImportBatch): string {
  const count = IMPORTABLE.reduce((sum, category) => sum + (batch.added[category] ?? 0), 0);
  return m.settingsBrowserImportBatch({
    source: sourceName(batch.source),
    when: formatDate(new Date(batch.at), { month: "short", day: "numeric" }),
    count,
  });
}

/** Where the flow stands: a source to pick, a file being read, a preview, or what an import did. */
type Step =
  | { at: "start" }
  | { at: "reading"; id: string; file: string }
  | { at: "preview"; preview: BrowserImportPreview; ticked: ImportableCategory[]; failed?: string }
  | { at: "done"; file: string; counts: Extract<BrowserImportAnswer, { ok: true }>["counts"] };

let previews = 0;
function previewId(): string {
  previews += 1;
  return `import-${Date.now().toString(36)}-${previews}`;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

export function BrowserImportSection() {
  const thisMac = useShellStore((s) => s.thisMac);
  if (isView(thisMac)) return null;
  return <BrowserImportFlow />;
}

function BrowserImportFlow() {
  const ids = useId();
  const [view, setView] = useState<BrowserImportsView | null>(null);
  const [source, setSource] = useState<BrowserImportSource | null>(null);
  const [step, setStep] = useState<Step>({ at: "start" });
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  /** The import whose Remove is on its way, or "*" for Remove all. */
  const [removing, setRemoving] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLElement | null>(null);
  const reading = useRef<string | null>(null);
  const load = useCallback(async () => {
    setView(await window.infinitary.browser.imports.list().catch(() => null));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  // Each step puts the keys on its first control, so the flow runs by Tab, Space and Enter.
  // The step to focus is named, not flagged: a fast read can commit the preview while the
  // reading step's effect is still pending, and that effect must not take the focus for it.
  const focusFor = useRef<Step | null>(null);
  useEffect(() => {
    if (focusFor.current !== step) return;
    focusFor.current = null;
    const target = step.at === "start" ? choose.current : first.current;
    if (target) focusWithRing(target);
  }, [step]);
  const go = (next: Step) => {
    focusFor.current = next;
    setStep(next);
  };
  // Leaving Settings mid-read stops the read and lets its preview go.
  useEffect(
    () => () => {
      if (reading.current) void window.infinitary.browser.imports.cancel(reading.current);
    },
    [],
  );
  if (!view?.available) return null;

  const pick = async () => {
    if (!source) return;
    setError(null);
    const path = await window.infinitary.app.chooseFile().catch(() => null);
    if (!path) return;
    const id = previewId();
    reading.current = id;
    go({ at: "reading", id, file: fileName(path) });
    const answer = await window.infinitary.browser.imports
      .preview({ id, source, path })
      .catch(() => null);
    if (reading.current !== id) return;
    if (answer?.ok) {
      go({ at: "preview", preview: answer.preview, ticked: [] });
      return;
    }
    reading.current = null;
    go({ at: "start" });
    const words = answer ? refusalWords(answer.reason) : m.settingsBrowserImportFailed();
    setError(words);
  };
  const cancel = (id: string) => {
    reading.current = null;
    void window.infinitary.browser.imports.cancel(id);
    setError(null);
    go({ at: "start" });
  };
  const bring = async (preview: BrowserImportPreview, ticked: ImportableCategory[]) => {
    setImporting(true);
    const answer = await window.infinitary.browser.imports
      .import({ id: preview.id, categories: ticked })
      .catch(() => null);
    setImporting(false);
    if (answer?.ok) {
      reading.current = null;
      go({ at: "done", file: preview.file, counts: answer.counts });
      void load();
      return;
    }
    const words = (answer && refusalWords(answer.reason)) ?? m.settingsBrowserImportFailed();
    if (answer?.reason === "gone") {
      reading.current = null;
      setError(words);
      go({ at: "start" });
      return;
    }
    go({ at: "preview", preview, ticked, failed: words });
  };
  const remove = async (id: string | null) => {
    setRemoving(id ?? "*");
    setListError(null);
    try {
      setView(
        await (id === null
          ? window.infinitary.browser.imports.removeAll()
          : window.infinitary.browser.imports.remove(id)),
      );
    } catch {
      setListError(m.settingsBrowserImportFailed());
    } finally {
      setRemoving(null);
    }
  };

  return (
    <div data-browser-import="" style={{ marginTop: SECTION_GAP }}>
      <SectionLabel>{m.settingsBrowserImportTitle()}</SectionLabel>
      {/* Held, the introduction would describe an import the section cannot do. */}
      {!view.held && (
        <p className="fm-browser-import-lead" data-browser-import-lead="">
          {m.settingsBrowserImportLead()}
        </p>
      )}
      {view.held ? (
        <p
          role="status"
          className="fm-forges-box fm-browser-import-box fm-browser-import-line"
          data-browser-import-held={view.held}
        >
          {view.held === "no-key"
            ? m.settingsBrowserImportHeldNoKey()
            : view.held === "shared"
              ? m.settingsBrowserImportHeldShared()
              : m.settingsBrowserImportHeldLocked()}
        </p>
      ) : (
        <section aria-labelledby={`${ids}-flow`} className="fm-forges-box fm-browser-import-box">
          <h3 id={`${ids}-flow`} className="fm-browser-import-hidden">
            {m.settingsBrowserImportTitle()}
          </h3>
          {step.at === "start" && (
            <div className="fm-browser-import-step" data-browser-import-step="start">
              <fieldset className="fm-browser-import-fieldset">
                <legend className="fm-browser-import-legend">
                  {m.settingsBrowserImportSource()}
                </legend>
                <div className="fm-browser-import-sources">
                  {BROWSER_IMPORT_SOURCES.map((one) => (
                    <label key={one} className="fm-browser-import-choice">
                      <input
                        type="radio"
                        name={`${ids}-source`}
                        value={one}
                        checked={source === one}
                        data-browser-import-source={one}
                        onChange={() => {
                          setSource(one);
                          setError(null);
                        }}
                      />
                      <span>{sourceName(one)}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {source && <Support source={source} />}
              {error && (
                <p role="status" className="fm-private-sites-error" data-browser-import-error="">
                  {error}
                </p>
              )}
              <div className="fm-forges-aside-actions">
                <Button
                  ref={choose}
                  variant="primary"
                  size="sm"
                  off={!source}
                  note={source ? undefined : m.settingsBrowserImportPickSource()}
                  data-browser-import-choose=""
                  onClick={() => void pick()}
                >
                  {m.settingsBrowserImportChoose()}
                </Button>
              </div>
            </div>
          )}
          {step.at === "reading" && (
            <div
              className="fm-browser-import-step"
              data-browser-import-step="reading"
              role="status"
              aria-live="polite"
            >
              <p className="fm-browser-import-line">
                {m.settingsBrowserImportReading({ file: step.file })}
              </p>
              <div className="fm-forges-aside-actions">
                <Button
                  ref={(element) => {
                    first.current = element;
                  }}
                  variant="secondary"
                  size="sm"
                  data-browser-import-cancel=""
                  onClick={() => cancel(step.id)}
                >
                  {m.settingsBrowserImportCancel()}
                </Button>
              </div>
            </div>
          )}
          {step.at === "preview" && (
            <PreviewStep
              step={step}
              busy={importing}
              first={first}
              onTick={(ticked) => setStep({ ...step, ticked })}
              onImport={() => void bring(step.preview, step.ticked)}
              onCancel={() => cancel(step.preview.id)}
            />
          )}
          {step.at === "done" && (
            <div className="fm-browser-import-step" data-browser-import-step="done">
              <p className="fm-browser-import-line" role="status">
                {m.settingsBrowserImportDone({ file: step.file })}
              </p>
              <ul className="fm-browser-import-counts">
                {IMPORTABLE.filter((category) => step.counts[category]).map((category) => {
                  const counts = step.counts[category];
                  if (!counts) return null;
                  return (
                    <li key={category} data-browser-import-result={category}>
                      {m.settingsBrowserImportResult({
                        category: categoryName(category),
                        counts: [
                          m.settingsBrowserImportAdded({ count: counts.added }),
                          counts.already > 0
                            ? m.settingsBrowserImportAlready({ count: counts.already })
                            : null,
                          counts.skipped > 0
                            ? m.settingsBrowserImportSkipped({ count: counts.skipped })
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · "),
                      })}
                    </li>
                  );
                })}
              </ul>
              <div className="fm-forges-aside-actions">
                <Button
                  ref={(element) => {
                    first.current = element;
                  }}
                  variant="secondary"
                  size="sm"
                  data-browser-import-finish=""
                  onClick={() => go({ at: "start" })}
                >
                  {m.settingsBrowserImportFinish()}
                </Button>
              </div>
            </div>
          )}
        </section>
      )}
      <Imported
        batches={view.batches}
        busy={removing}
        error={listError}
        onRemove={(id) => void remove(id)}
      />
    </div>
  );
}

/** What each category of the chosen browser comes from, or why it does not. */
function Support({ source }: { source: BrowserImportSource }) {
  return (
    <div className="fm-browser-import-support" data-browser-import-support={source}>
      <p className="fm-browser-import-how">{howToExport(source)}</p>
      <ul className="fm-browser-import-categories">
        {(["bookmarks", "history", "cookies", "extensions"] as const).map((category) => {
          const support = categorySupport(source, category);
          return (
            <li
              key={category}
              data-browser-import-category={category}
              data-browser-import-support-state={support}
            >
              <span className="fm-browser-import-category">{categoryName(category)}</span>
              <span className={support === "export" ? "" : "fm-browser-import-quiet"}>
                {supportWords(source, category)}
              </span>
            </li>
          );
        })}
        <li data-browser-import-category="passwords" data-browser-import-support-state="never">
          <span className="fm-browser-import-category">{m.settingsBrowserImportPasswords()}</span>
          <span className="fm-browser-import-quiet">{m.settingsBrowserImportNever()}</span>
        </li>
      </ul>
    </div>
  );
}

function PreviewStep({
  step,
  busy,
  first,
  onTick,
  onImport,
  onCancel,
}: {
  step: Extract<Step, { at: "preview" }>;
  busy: boolean;
  first: RefObject<HTMLElement | null>;
  onTick: (ticked: ImportableCategory[]) => void;
  onImport: () => void;
  onCancel: () => void;
}) {
  const { preview, ticked, failed } = step;
  const none = ticked.length === 0;
  return (
    <div className="fm-browser-import-step" data-browser-import-step="preview">
      <fieldset className="fm-browser-import-fieldset" disabled={busy}>
        <legend className="fm-browser-import-legend">
          {m.settingsBrowserImportWhat({ file: preview.file })}
        </legend>
        {preview.categories.map((one, index) => (
          <div key={one.category} className="fm-browser-import-pick">
            <label className="fm-browser-import-choice">
              <input
                ref={
                  index === 0
                    ? (element) => {
                        first.current = element;
                      }
                    : undefined
                }
                type="checkbox"
                checked={ticked.includes(one.category)}
                data-browser-import-tick={one.category}
                onChange={(event) =>
                  onTick(
                    event.target.checked
                      ? IMPORTABLE.filter(
                          (category) => category === one.category || ticked.includes(category),
                        )
                      : ticked.filter((category) => category !== one.category),
                  )
                }
              />
              <span className="fm-browser-import-category">{categoryName(one.category)}</span>
              <span className="fm-browser-import-quiet" data-browser-import-counts={one.category}>
                {countWords(one)}
              </span>
            </label>
            {one.samples.length > 0 && (
              <ul
                className="fm-browser-import-samples"
                aria-label={m.settingsBrowserImportSamples()}
              >
                {one.samples.map((sample) => (
                  <li key={sample.url}>
                    {sample.title && (
                      <span className="fm-browser-import-sample-title">{sample.title}</span>
                    )}
                    <span className="fm-browser-import-url">{sample.url}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </fieldset>
      {preview.notYet.map((category) => (
        <p key={category} className="fm-browser-import-note" data-browser-import-not-yet={category}>
          {category === "cookies"
            ? m.settingsBrowserImportFoundCookies()
            : m.settingsBrowserImportFoundExtensions()}
        </p>
      ))}
      {preview.neverImported.length > 0 && (
        <p className="fm-browser-import-note" data-browser-import-never-imported="">
          {m.settingsBrowserImportNeverImported()}
        </p>
      )}
      {failed && (
        <p role="alert" className="fm-private-sites-error" data-browser-import-error="">
          {failed}
        </p>
      )}
      <div className="fm-forges-aside-actions">
        <Button
          variant="primary"
          size="sm"
          off={none}
          note={none ? m.settingsBrowserImportTickOne() : undefined}
          pending={busy}
          data-browser-import-import=""
          onClick={onImport}
        >
          {failed ? m.settingsBrowserImportTryAgain() : m.settingsBrowserImportImport()}
        </Button>
        <Button variant="ghost" size="sm" data-browser-import-cancel="" onClick={onCancel}>
          {m.settingsBrowserImportCancel()}
        </Button>
      </div>
    </div>
  );
}

/** Each import with what it alone added, Remove, and Remove all under the list. */
function Imported({
  batches,
  busy,
  error,
  onRemove,
}: {
  batches: BrowserImportBatch[];
  busy: string | null;
  error: string | null;
  onRemove: (id: string | null) => void;
}) {
  if (batches.length === 0) return null;
  return (
    <div className="fm-browser-import-imported" data-browser-import-list="">
      <div className="fm-browser-import-legend">{m.settingsBrowserImportImported()}</div>
      <ul
        className="fm-forges-box fm-private-sites-list"
        aria-label={m.settingsBrowserImportImported()}
      >
        {batches.map((batch) => (
          <li key={batch.id} className="fm-private-sites-row" data-browser-import-batch={batch.id}>
            <span className="fm-browser-import-batch">
              <span className="fm-private-sites-name">{batch.file}</span>
              <span className="fm-browser-import-quiet">{batchWords(batch)}</span>
            </span>
            <Button
              variant="secondary"
              size="sm"
              aria-label={m.settingsBrowserImportRemoveLabel({ file: batch.file })}
              pending={busy === batch.id}
              data-browser-import-remove={batch.id}
              onClick={() => onRemove(batch.id)}
            >
              {m.settingsBrowserImportRemove()}
            </Button>
          </li>
        ))}
      </ul>
      {error && (
        <p role="status" className="fm-private-sites-error">
          {error}
        </p>
      )}
      <div className="fm-browser-import-remove-all">
        <span className="fm-browser-import-quiet">{m.settingsBrowserImportRemoveAllHint()}</span>
        <Button
          variant="secondary"
          size="sm"
          pending={busy === "*"}
          data-browser-import-remove-all=""
          onClick={() => onRemove(null)}
        >
          {m.settingsBrowserImportRemoveAll()}
        </Button>
      </div>
    </div>
  );
}
