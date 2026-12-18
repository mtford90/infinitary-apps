/**
 * A thread's function that reads the volume holding one path: its reading,
 * null for a path that is not there, or undefined where it cannot tell.
 */
const READ_ONE = `
  const { realpathSync, statSync, statfsSync } = require("node:fs");
  const { execFile, execFileSync } = require("node:child_process");
  // macOS counts space it can purge (Time Machine local snapshots, caches) as available to apps,
  // but statfs does not, so the plain figure can read near-full on a disk apps can still fill.
  // This asks Foundation for the difference once a minute per volume, in a short-lived osascript,
  // and adds it to each fresh statfs reading so the figure still moves every round.
  // A first read waits for the answer so no reading starts from the plain figure; a stale one is
  // reused while a refresh runs. A failed lookup counts no purgeable space.
  const PURGEABLE_MS = 60000;
  const PURGEABLE_SCRIPT = 'ObjC.import("Foundation"); function run(argv) { const url = $.NSURL.fileURLWithPath(argv[0]); const value = (key) => { const ref = Ref(); url.getResourceValueForKeyError(ref, key, null); return Number(ObjC.unwrap(ref[0])); }; return JSON.stringify(value("NSURLVolumeAvailableCapacityForImportantUsageKey") - value("NSURLVolumeAvailableCapacityKey")); }';
  const purgeable = new Map();
  const parsePurgeable = (text) => { const bytes = Number(JSON.parse(text)); return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : 0; };
  const purgeableArgs = (mountPath) => ["-l", "JavaScript", "-e", PURGEABLE_SCRIPT, mountPath];
  const purgeableBytes = (mountPath) => {
    if (process.platform !== "darwin") return 0;
    const known = purgeable.get(mountPath);
    const now = Date.now();
    if (!known) {
      let bytes = 0;
      try { bytes = parsePurgeable(execFileSync("/usr/bin/osascript", purgeableArgs(mountPath), { encoding: "utf8", timeout: 2000 })); } catch {}
      purgeable.set(mountPath, { bytes, at: now, refreshing: false });
      return bytes;
    }
    if (now - known.at >= PURGEABLE_MS && !known.refreshing) {
      known.refreshing = true;
      execFile("/usr/bin/osascript", purgeableArgs(mountPath), { encoding: "utf8", timeout: 2000 }, (error, out) => {
        let bytes = 0;
        try { if (!error) bytes = parsePurgeable(out); } catch {}
        purgeable.set(mountPath, { bytes, at: Date.now(), refreshing: false });
      });
    }
    return known.bytes;
  };
  const { dirname } = require("node:path");
  const { createHash } = require("node:crypto");
  const read = (path) => { try {
    const meta = statSync(path, { bigint: true });
    const fs = statfsSync(path, { bigint: true });
    const root = (entry) => [entry.dev, entry.ino, entry.birthtimeNs].join(":");
    let mountPath = realpathSync(path);
    let mount = meta;
    for (let parent = dirname(mountPath); parent !== mountPath; parent = dirname(mountPath)) {
      const entry = statSync(parent, { bigint: true });
      if (entry.dev !== meta.dev) break;
      mountPath = parent;
      mount = entry;
    }
    const current = statSync(path, { bigint: true });
    const currentMount = statSync(mountPath, { bigint: true });
    const totalBytes = Number(fs.blocks * fs.bsize);
    const freeBytes = Math.min(totalBytes, Number(fs.bavail * fs.bsize) + purgeableBytes(mountPath));
    const stable = root(meta) === root(current) && root(mount) === root(currentMount);
    return stable && Number.isSafeInteger(freeBytes) && Number.isSafeInteger(totalBytes) &&
      freeBytes >= 0 && totalBytes > 0 && freeBytes <= totalBytes ? {
        device: meta.dev, freeBytes, totalBytes,
        mountIdentity: createHash("sha256").update(JSON.stringify([mountPath, root(mount), fs.type.toString()])).digest("hex"),
        volumeIdentity: createHash("sha256").update(root(current)).digest("hex"),
      } : undefined;
  } catch (error) {
    return error.code === "ENOENT" ? null : undefined;
  } };
`;

/** A thread that reads the path or list of paths it is started with, then ends. */
export const READ_VOLUME = `${READ_ONE}
  const { parentPort, workerData } = require("node:worker_threads");
  // A list answers path by path, so a path that blocks leaves the answers before it delivered.
  if (Array.isArray(workerData)) for (const path of workerData) parentPort.postMessage([path, read(path)]);
  else parentPort.postMessage(read(workerData));
`;

/** A thread kept between readings: each path sent to it is answered with its volume's reading, in order. */
export const READ_VOLUMES = `${READ_ONE}
  const { parentPort } = require("node:worker_threads");
  parentPort.on("message", (path) => parentPort.postMessage(read(path)));
`;
