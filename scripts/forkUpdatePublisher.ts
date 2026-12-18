import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  createWriteStream,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { createRequire } from "node:module";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { pipeline } from "node:stream/promises";
import ts from "typescript";
import { z } from "zod";
import { hostEnv } from "../src/core/hostEnv";
import { GIT_COMMIT, SHA256 } from "../src/core/update/updateChannels";
import { forkUpdateRoot } from "../src/main/host/forkActivation";
import { installedForkUpdateDriver } from "../src/main/host/forkStaging";
import { buildIdentitySchema } from "../src/shared/buildIdentity";
import { isNewerVersion } from "../src/shared/semver";
import { DEV_USER_DATA_FOLDER } from "../src/shared/userDataFolders";
import { REPO_ROOT } from "./moduleRunner.ts";

const receipt = z.strictObject({
  version: z.string(),
  commit: z.string().regex(GIT_COMMIT),
  sha256: z.string().regex(SHA256),
});

// Read both pins without executing either build or consulting the profile. A new way of
// defining a format needs a new reader before it can qualify an offer.
function activationFormat(mirror: string, commit: string) {
  const env = hostEnv({
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_ALLOW_PROTOCOL: "",
  });
  const read = (...args: string[]) =>
    execFileSync("git", ["cat-file", ...args], {
      cwd: mirror,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  const unavailable = new Error(
    `Cannot verify DATABASE_VERSION and PERSISTED_FORMAT_REVISION at ${commit} in the local mirror.`,
  );
  function initializer(file: string, name: string) {
    const source = read("blob", `${commit}:src/core/storage/${file}.ts`);
    const tree = ts.createSourceFile(`${file}.ts`, source, ts.ScriptTarget.Latest);
    for (const statement of tree.statements) {
      if (
        !ts.isVariableStatement(statement) ||
        !(statement.declarationList.flags & ts.NodeFlags.Const) ||
        !statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      )
        continue;
      for (const declaration of statement.declarationList.declarations) {
        if (
          ts.isIdentifier(declaration.name) &&
          declaration.name.text === name &&
          declaration.initializer
        )
          return declaration.initializer;
      }
    }
    throw unavailable;
  }
  try {
    if (read("-t", commit).trim() !== "commit") throw unavailable;
    const database = initializer("db", "DATABASE_VERSION");
    const migrations = initializer("migrations", "MIGRATIONS");
    const revision = initializer("savedDataCompatibility", "PERSISTED_FORMAT_REVISION");
    if (
      !ts.isPropertyAccessExpression(database) ||
      !ts.isIdentifier(database.expression) ||
      database.expression.text !== "MIGRATIONS" ||
      database.name.text !== "length" ||
      !ts.isArrayLiteralExpression(migrations) ||
      migrations.elements.some(ts.isSpreadElement) ||
      !ts.isNumericLiteral(revision)
    )
      throw unavailable;
    return { database: migrations.elements.length, persisted: Number(revision.text) };
  } catch (cause) {
    if (cause === unavailable) throw cause;
    throw new Error(unavailable.message, { cause });
  }
}

// Trust the checkout's packaging overlay, never a publisher supplied alongside the archive.
function forkPublisher() {
  const require = createRequire(import.meta.url);
  const yaml = createRequire(require.resolve("electron-builder/package.json"))("js-yaml") as {
    load(text: string): unknown;
  };
  const config = yaml.load(readFileSync(join(REPO_ROOT, "electron-builder.fork.yml"), "utf8"));
  const publisher = buildIdentitySchema.shape.forkPublisher.unwrap();
  return z.object({ extraMetadata: z.object({ infinitaryForkPublisher: publisher }) }).parse(config)
    .extraMetadata.infinitaryForkPublisher;
}

function privateDirectory(path: string) {
  mkdirSync(path, { mode: 0o700, recursive: true });
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
    throw new Error("fork-inbox-directory-not-private");
}

async function privateFile(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid?.() ||
      (stat.mode & 0o077) !== 0 ||
      stat.nlink !== 1
    )
      throw new Error("fork-inbox-file-not-private");
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function publish(
  inbox: string,
  lock: number,
  archive: string,
  currentVersion: string,
  pins: z.infer<typeof receipt>,
) {
  const offer = join(inbox, "offer.json");
  if (lstatSync(offer, { throwIfNoEntry: false })) {
    await using file = await privateFile(offer);
    const previous = receipt.parse(JSON.parse(await file.readFile("utf8")));
    if (!isNewerVersion(pins.version, previous.version)) throw new Error("fork-offer-not-newer");
  }

  // Verify a private snapshot with the installed reader. Only its inputs move to the real inbox.
  const scratch = mkdtempSync(join(inbox, ".publish-"));
  try {
    const draft = join(forkUpdateRoot(scratch), "inbox");
    mkdirSync(draft, { recursive: true, mode: 0o700 });
    const name = `${pins.sha256}.zip`;
    const zip = join(draft, name);
    const manifest = join(draft, "offer.json");
    await using source = await privateFile(archive);
    await pipeline(
      source.createReadStream(),
      createWriteStream(zip, { flags: "wx", mode: 0o600, flush: true }),
    );
    writeFileSync(manifest, JSON.stringify(pins), { flag: "wx", mode: 0o600, flush: true });
    const driver = installedForkUpdateDriver({
      dataDir: scratch,
      executable: process.execPath,
      switchProfile: false,
      currentVersion,
      publisher: forkPublisher(),
      signal: new AbortController().signal,
    });
    if (!(await driver.prepare())) throw new Error("fork-offer-not-prepared");

    const destination = join(inbox, name);
    if (lstatSync(destination, { throwIfNoEntry: false })) {
      // A killed publish can leave a complete archive but no receipt. Never overwrite worker bytes.
      await using existing = await privateFile(destination);
      const hash = createHash("sha256");
      for await (const chunk of existing.createReadStream()) hash.update(chunk);
      if (hash.digest("hex") !== pins.sha256) throw new Error("fork-existing-archive-mismatch");
    } else {
      renameSync(zip, destination);
    }
    fsyncSync(lock);
    renameSync(manifest, offer);
    fsyncSync(lock);
    return pins;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export async function publishForkUpdate(args: string[]) {
  const [
    home,
    dataDir,
    currentVersion,
    currentCommit,
    mirror,
    archive,
    version,
    commit,
    sha256,
    ...extra
  ] = args;
  if (
    !home ||
    !dataDir ||
    !currentVersion ||
    !currentCommit ||
    !mirror ||
    !archive ||
    !version ||
    !commit ||
    !sha256 ||
    extra.length
  )
    throw new Error(
      "Usage: publish-fork-update.ts HOSTNAME FORK_DATA_DIR CURRENT_VERSION CURRENT_COMMIT LOCAL_MIRROR ARCHIVE VERSION COMMIT SHA256",
    );
  if (process.platform !== "darwin" || home !== hostname()) throw new Error("fork-wrong-home");
  const pins = receipt.parse({ version, commit, sha256 });
  if (!isNewerVersion(version, currentVersion)) throw new Error("fork-candidate-not-newer");
  if (!GIT_COMMIT.test(currentCommit) || realpathSync.native(mirror) !== mirror)
    throw new Error("Expected a full receiving build commit and canonical local mirror path.");
  const receiving = activationFormat(mirror, currentCommit);
  const candidate = activationFormat(mirror, pins.commit);
  if (receiving.database !== candidate.database || receiving.persisted !== candidate.persisted)
    throw new Error(
      `Incompatible fork update: receiving DATABASE_VERSION=${receiving.database}, PERSISTED_FORMAT_REVISION=${receiving.persisted}; candidate DATABASE_VERSION=${candidate.database}, PERSISTED_FORMAT_REVISION=${candidate.persisted}. Both must match for Restart.`,
    );
  const data = lstatSync(dataDir);
  if (
    basename(dataDir) !== DEV_USER_DATA_FOLDER ||
    !data.isDirectory() ||
    data.uid !== process.getuid?.() ||
    (data.mode & 0o022) !== 0 ||
    realpathSync.native(dataDir) !== dataDir ||
    realpathSync.native(archive) !== archive
  )
    throw new Error("fork-unsafe-publish-path");
  const root = forkUpdateRoot(dataDir);
  privateDirectory(root);
  const inbox = join(root, "inbox");
  privateDirectory(inbox);
  // Darwin open(2): serialize the read/compare/rename across processes without a stale lock after death.
  const O_EXLOCK = 0x20;
  const lock = openSync(
    inbox,
    constants.O_RDONLY |
      constants.O_DIRECTORY |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK |
      O_EXLOCK,
  );
  try {
    return await publish(inbox, lock, archive, currentVersion, pins);
  } finally {
    closeSync(lock);
  }
}
