#!/usr/bin/env node
import { join } from "node:path";
import { openModuleRunner, REPO_ROOT } from "./moduleRunner.ts";

const runner = await openModuleRunner();
try {
  const { publishForkUpdate } = await runner.import<typeof import("./forkUpdatePublisher.ts")>(
    join(REPO_ROOT, "scripts/forkUpdatePublisher.ts"),
  );
  console.log(JSON.stringify(await publishForkUpdate(process.argv.slice(2))));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
} finally {
  await runner.close();
}
