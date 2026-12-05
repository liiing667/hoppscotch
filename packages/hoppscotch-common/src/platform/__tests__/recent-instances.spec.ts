import { describe, expect, it } from "vitest"

import type { Instance, InstanceKind } from "../instance"
import {
  getInstanceIdentity,
  isSameInstanceIdentity,
  MAX_RECENT_INSTANCES,
  mergeRecentInstance,
  normalizeRecentInstances,
  refreshRecentInstanceMetadata,
  removeRecentInstanceByIdentity,
} from "../recent-instances"

const makeInstance = (overrides: Partial<Instance>): Instance => ({
  kind: "on-prem",
  serverUrl: "https://acme.example.com/desktop-app-server",
  displayName: "Acme",
  version: "26.11.1",
  lastUsed: "2026-12-01T00:00:00.000Z",
  bundleName: "acme",
  ...overrides,
})

describe("compound instance identity", () => {
  it("distinguishes instances by kind even when the server URL matches", () => {
    const onPrem = makeInstance({ kind: "on-prem" })
    const cloudOrg = makeInstance({ kind: "cloud-org" })

    expect(getInstanceIdentity(onPrem)).not.toBe(
      getInstanceIdentity(cloudOrg)
    )
    expect(isSameInstanceIdentity(onPrem, cloudOrg)).toBe(false)
    expect(
      isSameInstanceIdentity(onPrem, makeInstance({ kind: "on-prem" }))
    ).toBe(true)
  })
})

describe("normalizeRecentInstances", () => {
  it("deduplicates by compound identity, keeping the freshest entry", () => {
    const older = makeInstance({
      lastUsed: "2026-11-01T00:00:00.000Z",
    })
    const duplicateButNewer = makeInstance({
      version: "27.0.0",
      lastUsed: "2026-12-01T00:00:00.000Z",
    })
    const siblingKind = makeInstance({ kind: "cloud-org" })

    const result = normalizeRecentInstances([
      duplicateButNewer,
      siblingKind,
      older,
    ])

    expect(result).toHaveLength(2)
    expect(result[0].version).toBe("27.0.0")
  })

  it("keeps different kinds on the same server URL as separate records", () => {
    const kinds: InstanceKind[] = ["on-prem", "cloud-org", "cloud"]
    const instances = kinds.map((kind) => makeInstance({ kind }))

    const result = normalizeRecentInstances(instances)

    expect(result).toHaveLength(3)
    expect(new Set(result.map(getInstanceIdentity)).size).toBe(3)
  })

  it("orders most-recent-first and enforces the ten-entry cap", () => {
    const instances = Array.from({ length: 12 }, (_, index) =>
      makeInstance({
        serverUrl: `https://host-${index}.example.com`,
        lastUsed: new Date(2026, 0, index + 1).toISOString(),
      })
    )

    const result = normalizeRecentInstances(instances)

    expect(result).toHaveLength(MAX_RECENT_INSTANCES)
    expect(result[0].serverUrl).toBe("https://host-11.example.com")
    expect(result[9].serverUrl).toBe("https://host-2.example.com")
  })
})

describe("mergeRecentInstance", () => {
  it("prepends a brand-new identity", () => {
    const existing = makeInstance({
      serverUrl: "https://older.example.com",
      lastUsed: "2026-11-01T00:00:00.000Z",
    })

    const result = mergeRecentInstance(
      [existing],
      makeInstance({ serverUrl: "https://newer.example.com" }),
      "2026-12-05T00:00:00.000Z"
    )

    expect(result).toHaveLength(2)
    expect(result[0].serverUrl).toBe("https://newer.example.com")
    expect(result[0].lastUsed).toBe("2026-12-05T00:00:00.000Z")
  })

  it("refreshes a repeat join of the same identity instead of duplicating", () => {
    const current = [makeInstance({ version: "1.0.0" })]

    const result = mergeRecentInstance(
      current,
      makeInstance({ version: "2.0.0" }),
      "2026-12-05T00:00:00.000Z"
    )

    expect(result).toHaveLength(1)
    expect(result[0].version).toBe("2.0.0")
    expect(result[0].lastUsed).toBe("2026-12-05T00:00:00.000Z")
  })

  it("lets two kinds join the same server URL without collapsing", () => {
    let result = mergeRecentInstance(
      [],
      makeInstance({ kind: "on-prem" }),
      "2026-12-05T00:00:00.000Z"
    )
    result = mergeRecentInstance(
      result,
      makeInstance({ kind: "cloud-org" }),
      "2026-12-05T00:01:00.000Z"
    )

    expect(result).toHaveLength(2)
    expect(result.map((i) => i.kind).sort()).toEqual([
      "cloud-org",
      "on-prem",
    ])
  })
})

describe("removeRecentInstanceByIdentity", () => {
  it("removes only the targeted kind+serverUrl pair", () => {
    const onPrem = makeInstance({ kind: "on-prem" })
    const cloudOrg = makeInstance({ kind: "cloud-org" })

    const result = removeRecentInstanceByIdentity([onPrem, cloudOrg], onPrem)

    expect(result).toHaveLength(1)
    expect(result[0].kind).toBe("cloud-org")
  })

  it("preserves vendored built-in entries unconditionally", () => {
    const vendored = makeInstance({
      kind: "vendored",
      serverUrl: "app://hoppscotch",
    })

    const result = removeRecentInstanceByIdentity([vendored], vendored)

    expect(result).toEqual([vendored])
  })

  it("leaves the list untouched when the identity is absent", () => {
    const cloudOrg = makeInstance({ kind: "cloud-org" })

    const result = removeRecentInstanceByIdentity(
      [cloudOrg],
      makeInstance({ kind: "on-prem" })
    )

    expect(result).toEqual([cloudOrg])
  })
})

describe("refreshRecentInstanceMetadata", () => {
  it("updates one identity without touching sibling kinds", () => {
    const onPrem = makeInstance({ kind: "on-prem", version: "1.0.0" })
    const cloudOrg = makeInstance({ kind: "cloud-org", version: "1.0.0" })

    const result = refreshRecentInstanceMetadata(
      [onPrem, cloudOrg],
      {
        kind: "on-prem",
        serverUrl: onPrem.serverUrl,
        version: "2.0.0",
        bundleName: "acme-v2",
      },
      "2026-12-05T00:00:00.000Z"
    )

    expect(result.find((i) => i.kind === "on-prem")).toMatchObject({
      version: "2.0.0",
      bundleName: "acme-v2",
      lastUsed: "2026-12-05T00:00:00.000Z",
    })
    expect(result.find((i) => i.kind === "cloud-org")).toMatchObject({
      version: "1.0.0",
    })
  })

  it("does not insert an unknown identity", () => {
    const result = refreshRecentInstanceMetadata([], makeInstance({}))
    expect(result).toEqual([])
  })
})
