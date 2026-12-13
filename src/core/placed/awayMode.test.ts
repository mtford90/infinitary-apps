import { AWAY_RUNS } from "@shared/load";
import { describe, expect, it } from "vitest";
import { AwayMode } from "./awayMode";

// INFI-119, the captain's ask: "a mode that allows you to heavily use" their laptop
// while they are away, which ends by itself once they are back at it.
function mode() {
  const told = { changed: 0, ended: 0 };
  const away = new AwayMode({
    changed: () => told.changed++,
    ended: () => told.ended++,
  });
  return { away, told };
}

describe("away mode", () => {
  it("turned on at the computer, starts more runs only once the person leaves and ends when they are back", () => {
    const { away, told } = mode();
    away.heard(true);
    away.set(true);
    expect(away.startsAtOnce()).toBe(1);
    away.heard(false);
    expect(away.startsAtOnce()).toBe(AWAY_RUNS);
    away.heard(true);
    expect([away.on(), away.startsAtOnce()]).toEqual([false, 1]);
    expect(told).toEqual({ changed: 2, ended: 1 });
    // Leaving again later starts nothing more: the mode ended.
    away.heard(false);
    expect(away.startsAtOnce()).toBe(1);
  });

  it("turned on from a phone while nobody is at the computer, starts more runs at once and ends at the person's return", () => {
    const { away, told } = mode();
    away.heard(false);
    away.set(true);
    expect(away.startsAtOnce()).toBe(AWAY_RUNS);
    away.heard(true);
    expect(away.on()).toBe(false);
    expect(told).toEqual({ changed: 2, ended: 1 });
  });

  it("starts nothing more where no window says whether someone is there", () => {
    const { away, told } = mode();
    away.set(true);
    expect([away.on(), away.startsAtOnce()]).toEqual([true, 1]);
    expect(told).toEqual({ changed: 0, ended: 0 });
  });

  it("turned off by hand while away, drops back to one without saying the person came back", () => {
    const { away, told } = mode();
    away.heard(false);
    away.set(true);
    away.set(false);
    expect(away.startsAtOnce()).toBe(1);
    expect(told).toEqual({ changed: 2, ended: 0 });
  });
});
