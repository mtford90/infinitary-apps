import type { HostChildSpawner } from "@core/host";
import { createQuietUtilitySpawner } from "./quietUtilityProcess";

/**
 * The process one file the files command copies is set aside in, as a
 * utility process: closing a handle to a file drops every lock its process
 * holds on that file, so the copy's opens and closes never happen in the
 * app's own process, whose SQLite holds locks on its record
 * (src/core/files/setAside.ts). The entry is the built `setAsideProcess`
 * (src/core/files/setAsideProcess.ts). Its output goes nowhere: nothing
 * reads a copied file's content into a log.
 */
export function createSetAsideProcessSpawner(entryPath: string): HostChildSpawner {
  return createQuietUtilitySpawner(entryPath, "Infinitary File Copy");
}
