import type { ProcessReading } from "./processResources";

/**
 * The span over which a running run's own processor use is measured, and the use below
 * which it counts as idle against the at-once count (docs/heavy-runs.md, "Away mode"): a
 * long-lived server the line holds, such as a development server, uses its processors
 * rarely, so counting it would leave a busy computer no runs to start beside it.
 */
const BUSY_WINDOW_MS = 60_000;
const BUSY_PROCESSORS = 0.5;

/**
 * Each running run's processor milliseconds per process table, newest last, within
 * BUSY_WINDOW_MS, and when its unbroken measurement began. In memory only: a restart
 * measures afresh.
 */
export class BusyRuns {
  private readonly measured = new Map<
    string,
    { since: number; use: { at: number; ms: number }[] }
  >();

  /** A missing table breaks every run's measured window, so each one is measured afresh. */
  forget(): void {
    this.measured.clear();
  }

  /**
   * Adds each running run's processor time since the previous table. A process the previous
   * table did not list started since, so all its time is new; a process that ended since
   * takes its last interval with it, so a group's use is never overstated.
   */
  measure(
    previous: { rows: ProcessReading[]; at: number },
    rows: ProcessReading[],
    owners: Map<number, string>,
    running: readonly string[],
    at: number,
  ): void {
    if (at <= previous.at) return;
    const before = new Map(previous.rows.map((row) => [`${row.pid}:${row.started}`, row.cpuMs]));
    const used = new Map<string, number>();
    const unknown = new Set<string>();
    for (const row of rows) {
      const id = owners.get(row.pid);
      if (!id) continue;
      const earlier = before.get(`${row.pid}:${row.started}`);
      if (row.cpuMs === undefined || !Number.isFinite(row.cpuMs)) unknown.add(id);
      else used.set(id, (used.get(id) ?? 0) + Math.max(0, row.cpuMs - (earlier ?? 0)));
    }
    for (const id of running) {
      // A platform whose table gives no processor time leaves the run counted as busy.
      if (unknown.has(id) || !used.has(id)) {
        this.measured.delete(id);
        continue;
      }
      const measured = this.measured.get(id) ?? { since: previous.at, use: [] };
      const use = measured.use.filter((entry) => entry.at > at - BUSY_WINDOW_MS);
      use.push({ at, ms: used.get(id) ?? 0 });
      this.measured.set(id, { since: measured.since, use });
    }
    for (const id of this.measured.keys()) if (!running.includes(id)) this.measured.delete(id);
  }

  /**
   * Whether a running run counts against the at-once count: busy unless a whole
   * BUSY_WINDOW_MS of its own measured use averages under BUSY_PROCESSORS.
   */
  busy(id: string, at: number | undefined): boolean {
    const measured = this.measured.get(id);
    // Until a whole window has been measured, it counts as busy.
    if (!measured || at === undefined || at - measured.since < BUSY_WINDOW_MS) return true;
    let ms = 0;
    for (const entry of measured.use) {
      if (entry.at > at - BUSY_WINDOW_MS) ms += entry.ms;
    }
    return ms / BUSY_WINDOW_MS >= BUSY_PROCESSORS;
  }
}
