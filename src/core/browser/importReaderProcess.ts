import { childPort } from "../childPort";
import { type ImportReaderAnswer, type ImportReaderOrder, readExport } from "./importReaders";

/**
 * The process one export file is read in for the browser import's preview
 * (docs/task-browser.md, "Imported bookmarks and history"). Parsing a large
 * history or bookmarks file runs for seconds in one synchronous call, which
 * on the core's own thread would stop the window; here it stops nothing,
 * and Cancel ends it by stopping the process.
 *
 * It runs under Electron's `utilityProcess` in the app (reached through
 * `HostCapabilities.importReaderProcess`) and under a plain `fork` in tests.
 * It reads one file, answers, and its parent stops it then.
 */
const port = childPort<ImportReaderOrder, ImportReaderAnswer>();

port.listen((message) => {
  if (message.type !== "read") return;
  void readExport(message.path, new AbortController().signal).then((answer) =>
    port.send({ type: "read", answer }),
  );
});
