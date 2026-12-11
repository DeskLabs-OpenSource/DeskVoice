import { describe, expect, it } from "vitest";
import { allowedView, seenView, trunkFailure } from "./trunk-status";

describe("trunkFailure", () => {
  const leftOut = "This line was left out of the telephony configuration: a line recognized by IP accepts an address block of at most /16 (IPv4) or /32 (IPv6).";

  it("shows the reason of a line left out of the configuration, and of a line that asks for attention", () => {
    expect(trunkFailure({ status: "fail", lastError: leftOut })).toBe(leftOut);
    expect(trunkFailure({ status: "warn", lastError: "Try again in a minute." })).toBe("Try again in a minute.");
  });

  it("shows nothing for a working line, a line not tested yet, a new line or a failure without a reason", () => {
    expect(trunkFailure({ status: "ok", lastError: leftOut })).toBeNull();
    expect(trunkFailure({ status: "unverified", lastError: leftOut })).toBeNull();
    expect(trunkFailure(null)).toBeNull();
    expect(trunkFailure({ status: "fail", lastError: null })).toBeNull();
    expect(trunkFailure({ status: "fail", lastError: "" })).toBeNull();
  });
});

describe("allowedView", () => {
  const refusesAll = { status: "warn", lastError: "The exchange refuses this line's calls until the name sip.operadora.example resolves. Add the provider's addresses to Extra addresses." };
  const onlyExtras = { status: "warn", lastError: "Until the name sip.operadora.example resolves, the exchange accepts this line's calls only from Extra addresses." };
  const notApplied = { status: "unverified", lastError: null };
  const leftOut = { status: "fail", lastError: "This line was left out of the telephony configuration: a line that registers needs user and password." };
  const providerDown = { status: "fail", lastError: "The provider does not answer." };
  const line = (inboundAllowed: string[], state: { status: string; lastError: string | null }) => ({ inboundAllowed, ...state });

  it("with addresses: accepts only from the list and refuses the others", () => {
    expect(allowedView(line(["203.0.113.7"], { status: "ok", lastError: null }))).toEqual({ value: "list", others: true, warning: null });
    expect(allowedView(line(["203.0.113.7"], providerDown))).toEqual({ value: "list", others: true, warning: null });
  });

  it("an empty list always means the server refuses every call for the line (not applied, left out, provider down)", () => {
    for (const state of [notApplied, leftOut, providerDown, { status: "ok", lastError: null }]) {
      expect(allowedView(line([], state))).toEqual({ value: "allowedNone", others: false, warning: null });
    }
  });

  it("contract 8: a name that never resolved and no extras: no address, and the warning says the server refuses all until the name resolves", () => {
    expect(allowedView(line([], refusesAll))).toEqual({ value: "allowedNone", others: false, warning: "nameRefusesAll" });
  });

  it("contract 8: a name that never resolved with extras: the list is only the extras, and the warning says so", () => {
    expect(allowedView(line(["198.51.100.1"], onlyExtras))).toEqual({ value: "list", others: true, warning: "nameOnlyExtras" });
  });

  it("the warning only goes with the list it describes, and only while the line asks for attention", () => {
    expect(allowedView(line(["198.51.100.1"], refusesAll)).warning).toBeNull();
    expect(allowedView(line([], onlyExtras)).warning).toBeNull();
    expect(allowedView(line([], { ...refusesAll, status: "ok" })).warning).toBeNull();
  });

  it("the screen recognizes the same beginning the voice process writes", async () => {
    const { EMPTY_ALLOWED, ONLY_EXTRAS } = await import("../../../voice/src/trunks");
    expect(refusesAll.lastError.startsWith(EMPTY_ALLOWED)).toBe(true);
    expect(onlyExtras.lastError.startsWith(ONLY_EXTRAS)).toBe(true);
  });
});

describe("seenView (T6)", () => {
  const NOW = new Date("2026-11-30T12:00:00.000Z");
  const yesterday = "2026-11-29T12:00:00.000Z";
  const line = (inboundAllowed: string[], inboundSeen: Record<string, { at: string; calls: number }>) => seenView({ authMode: "register", inboundAllowed, inboundSeen }, NOW);

  it("every call came from the list", () => {
    expect(line(["203.0.113.9"], { "203.0.113.9": { at: yesterday, calls: 41 } })).toEqual({ rows: [{ address: "203.0.113.9", calls: 41, at: yesterday, inList: true }] });
  });

  it("some call came from outside the list: marked, from the most recent, nothing is added", () => {
    const view = line(["203.0.113.9"], { "203.0.113.9": { at: yesterday, calls: 41 }, "198.51.100.7": { at: "2026-11-30T10:00:00.000Z", calls: 2 } });
    expect(view?.rows.map((row) => [row.address, row.inList])).toEqual([
      ["198.51.100.7", false],
      ["203.0.113.9", true],
    ]);
    expect(Object.keys(view ?? {})).toEqual(["rows"]);
  });

  it("no call in the last 30 days, or an empty list", () => {
    expect(line(["203.0.113.9"], {})).toEqual({ rows: [] });
    expect(line(["203.0.113.9"], { "203.0.113.9": { at: "2026-10-30T11:59:59.000Z", calls: 9 } })).toEqual({ rows: [] });
    expect(line([], { "203.0.113.9": { at: yesterday, calls: 3 } })).toEqual({ rows: [{ address: "203.0.113.9", calls: 3, at: yesterday, inList: false }] });
  });

  it("an address inside a /24 and an IPv6 inside a /48 are on the list; one off by one is not", () => {
    const allowed = ["203.0.113.0/24", "2001:db8::/48"];
    const inList = (seen: Record<string, { at: string; calls: number }>, list = allowed) => Object.fromEntries((line(list, seen)?.rows ?? []).map((row) => [row.address, row.inList]));
    expect(inList({ "203.0.113.200": { at: yesterday, calls: 1 }, "2001:db8:0:9::1": { at: yesterday, calls: 1 } })).toEqual({ "203.0.113.200": true, "2001:db8:0:9::1": true });
    expect(inList({ "203.0.114.0": { at: yesterday, calls: 1 }, "2001:db8:1::": { at: yesterday, calls: 1 } })).toEqual({ "203.0.114.0": false, "2001:db8:1::": false });
    expect(inList({ "203.0.113.10": { at: yesterday, calls: 1 } }, ["203.0.113.9"])).toEqual({ "203.0.113.10": false });
  });

  it("a line recognized by IP has no block", () => {
    expect(seenView({ authMode: "ip", inboundAllowed: ["203.0.113.9"], inboundSeen: { "203.0.113.9": { at: yesterday, calls: 1 } } }, NOW)).toBeNull();
  });
});
