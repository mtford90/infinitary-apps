import { createHash, X509Certificate } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { customApiCaFixture } from "../helpers/customApiCaFixture";
import { scratchDir } from "../helpers/scratchDirs";
import { builtAppDir } from "./launch";
import { closeSite } from "./taskBrowser";

const HOST = "accounts.google.com";
const PRIVATE_ADDRESS = "fd54:17d5:ad09::1";
const SIGN_IN_PATH = "/statement-sign-in";

/** A test-only transport for the guarded first request; neither process needs a public route. */
export async function startWindowTaskIdentity() {
  const scratch = scratchDir("infinitary-window-request-identity-");
  const { leaf, leafKey } = customApiCaFixture(scratch);
  const key = new X509Certificate(leaf).publicKey.export({ format: "der", type: "spki" });
  const pin = createHash("sha256").update(key).digest("base64");
  const requests: { method: string | undefined; host: string | undefined; agent: string }[] = [];
  const server = createServer({ key: leafKey, cert: leaf }, (request, response) => {
    if (request.url !== SIGN_IN_PATH) {
      response.writeHead(404).end();
      return;
    }
    requests.push({
      method: request.method,
      host: request.headers.host,
      agent: request.headers["user-agent"] ?? "",
    });
    response
      .writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(
        "<!doctype html><title>Statement sign-in fixture</title><h1>Statement sign-in fixture</h1>",
      );
  });
  const appDir = builtAppDir();
  const entry = join(scratch, "entry.mjs");
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    const { port } = server.address() as AddressInfo;
    writeFileSync(
      entry,
      `import { app } from "electron";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
const dial = net.connect;
// Only the test's listed private address has a simulated route, after the real guard admits it.
net.connect = function (options, ...rest) {
  if (options?.host !== ${JSON.stringify(PRIVATE_ADDRESS)}) return dial.call(this, options, ...rest);
  if (options.port !== ${port}) throw new Error("Unexpected statement fixture port");
  return dial.call(this, { ...options, host: "127.0.0.1" }, ...rest);
};
syncBuiltinESMExports();
app.setAppPath(${JSON.stringify(appDir)});
await import(${JSON.stringify(pathToFileURL(join(appDir, "out/main/index.js")).href)});`,
    );
    return {
      host: HOST,
      url: `https://${HOST}:${port}${SIGN_IN_PATH}`,
      lookup: { [HOST]: [PRIVATE_ADDRESS] },
      entry,
      // Trust only the disposable server's key; no certificate goes into the host trust store.
      certificateSwitch: `--ignore-certificate-errors-spki-list=${pin}`,
      requests,
      close: () => closeSite(server),
    };
  } catch (error) {
    await closeSite(server);
    throw error;
  }
}
