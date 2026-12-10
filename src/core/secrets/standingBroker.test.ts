import { describe, expect, it } from "vitest";
import { disposableCustody } from "../../../tests/helpers/disposableCustody";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { SecretBroker } from "./brokers";
import { canonical, sha256 } from "./custody";
import { ProtectedSecrets } from "./protected";
import { SecretRequests } from "./requests";

// INFI-7: advisory suggestions must not interrupt existing brokered uses or bounded reads.
describe("standing suggestion and brokered reads", () => {
  it("keeps a waiting broker use and its bounded permission across preference changes", async () => {
    const delivered: string[] = [];
    const broker: SecretBroker = {
      id: "calendar",
      prepare: async (input) => ({
        facts: {
          broker: "calendar",
          label: "Calendar",
          destination: "https://calendar.example.test/events",
          operation: "Read calendar events",
          inputDigest: sha256(canonical(input)),
          read: true,
          result: "Trusted consumer",
          secrets: { bearer: "calendar" },
        },
        run: async (values) => {
          delivered.push(values.bearer?.toString() ?? "");
          return { completed: true };
        },
      }),
    };
    const options = {
      dir: scratchDir("standing-broker-"),
      custody: disposableCustody(),
      initialize: true,
      environment: () => ({}),
      brokers: [broker],
      authentication: { available: async () => true, confirm: async () => true },
    };
    const owner = await ProtectedSecrets.open(options);
    const entry = await owner.putSecret(
      "calendar",
      "Calendar",
      Buffer.from("invented-calendar-token"),
      { discoverable: true },
    );
    if (!entry) throw new Error("Credential was not saved");
    const requests = new SecretRequests(owner);
    const input = (id: string) => ({
      id,
      broker: "calendar",
      reason: "Read planning events",
      input: { calendar: "planning" },
    });
    const first = await requests.broker(input("first"));
    expect(first.state).toBe("waiting");
    const pending = requests.pending(first.request);
    if (!pending) throw new Error("Read did not wait");
    const revision = owner.authority()?.revision;
    expect(await owner.setStandingSuggestion(entry.ref, entry.revision, true)).toBe(true);
    expect(owner.authority()?.revision).toBe(revision);
    const proof = await owner.confirmShortRead(
      first.request,
      pending.digest,
      pending.expires,
      "Allow this read",
    );
    expect((await requests.approve(first.request, proof))?.state).toBe("completed");
    owner.takeBrokerResult(first.request);
    expect(await owner.setStandingSuggestion(entry.ref, entry.revision, false)).toBe(true);
    const second = await requests.broker(input("second"));
    await expect.poll(() => requests.status(second.request)?.state).toBe("completed");
    expect(delivered).toEqual(["invented-calendar-token", "invented-calendar-token"]);
    const reopened = await ProtectedSecrets.open(options);
    expect(reopened.standingSuggested(entry.ref, entry.revision)).toBe(false);
  });
});
