import { beforeEach, describe, expect, it, vi } from "vitest"

import type { Instance } from "@hoppscotch/common/platform/instance"

const { removeMock } = vi.hoisted(() => ({
  removeMock: vi.fn(async () => ({ success: true })),
}))

vi.mock("@hoppscotch/plugin-appload", () => ({
  download: vi.fn(async () => ({
    success: true,
    version: "26.11.1",
    bundleName: "stub-bundle",
    serverUrl: "https://stub.example.com/desktop-app-server",
  })),
  load: vi.fn(async () => ({ success: true, windowLabel: "instance" })),
  close: vi.fn(async () => ({ success: true })),
  clear: vi.fn(async () => ({ success: true })),
  remove: removeMock,
}))

import { DesktopInstanceService } from "../desktop"
import { Store, __resetStore, __peek } from "@app/kernel/store"

const NAMESPACE = "hoppscotch-desktop.v1"

const makeInstance = (overrides: Partial<Instance>): Instance => ({
  kind: "on-prem",
  serverUrl: "https://acme.example.com/desktop-app-server",
  displayName: "Acme self-hosted",
  version: "26.11.1",
  lastUsed: new Date().toISOString(),
  bundleName: "acme",
  ...overrides,
})

const persistedRecent = (): Instance[] =>
  __peek<Instance[]>(NAMESPACE, "recentInstances") ?? []

/**
 * Drives the service's private TaskEither methods without pulling fp-ts into
 * the test's own code. The offline fp-ts stub makes each thunk resolve to a
 * plain Either.
 */
const run = async <A>(task: () => Promise<{ _tag: string; right?: A }>) => {
  const result = await task()
  if (result._tag === "Left") {
    throw new Error(String((result as unknown as { left: unknown }).left))
  }
  return result.right as A
}

describe("DesktopInstanceService recent-instances behavior", () => {
  let service: DesktopInstanceService

  beforeEach(async () => {
    vi.clearAllMocks()
    __resetStore()
    service = new DesktopInstanceService()
    await service.onServiceInit()
  })

  it("keeps both kinds when two instances join the same server near-simultaneously", async () => {
    const onPrem = makeInstance({
      kind: "on-prem",
      displayName: "Self-hosted",
    })
    const cloudOrg = makeInstance({
      kind: "cloud-org",
      displayName: "Org tenant",
    })

    // Fire both adds before either transaction reaches its write. The
    // serialization queue must make the second add observe the first's
    // committed list; previously both read the empty snapshot and only the
    // last-joined instance survived.
    const add = (instance: Instance) =>
      run(
        (
          service as unknown as {
            addToRecentInstancesTE: (
              i: Instance
            ) => () => Promise<{ _tag: string; right?: Instance[] }>
          }
        ).addToRecentInstancesTE(instance)
      )

    await Promise.all([add(onPrem), add(cloudOrg)])

    // Cross-check through both read models: the in-memory BehaviorSubject...
    // Service init seeds the built-in vendored instance, which is expected
    // to coexist with the two user-joined instances.
    expect(service.getRecentInstances()).toHaveLength(3)
    expect(
      service.getRecentInstances().map((i) => i.kind).sort()
    ).toEqual(["cloud-org", "on-prem", "vendored"])

    // ...and the store the service actually persisted to disk.
    expect(persistedRecent()).toHaveLength(3)
    expect(
      persistedRecent()
        .map((i) => `${i.kind}::${i.serverUrl}`)
        .sort()
    ).toEqual([
      `cloud-org::${onPrem.serverUrl}`,
      `on-prem::${onPrem.serverUrl}`,
      "vendored::app://hoppscotch",
    ])
  })

  it("removes one instance kind without deleting sibling kinds on the same server", async () => {
    const onPrem = makeInstance({ kind: "on-prem", bundleName: "acme-onprem" })
    const cloudOrg = makeInstance({
      kind: "cloud-org",
      bundleName: "acme-org",
    })
    const vendored = makeInstance({
      kind: "vendored",
      serverUrl: "app://hoppscotch",
      bundleName: "Hoppscotch",
    })
    await Store.set(NAMESPACE, "recentInstances", [
      onPrem,
      cloudOrg,
      vendored,
    ])
    ;(service as unknown as { recentInstances$: { next: (v: Instance[]) => void } })
      .recentInstances$.next([onPrem, cloudOrg, vendored])

    // Exercise the real public removal path: bundle removal + recent-list
    // update, exactly as the Switcher's confirm dialog triggers it.
    const result = await service.removeInstance(onPrem)

    expect(result.success).toBe(true)
    expect(removeMock).toHaveBeenCalledTimes(1)
    expect(removeMock).toHaveBeenCalledWith({
      bundleName: "acme-onprem",
      serverUrl: onPrem.serverUrl,
    })

    // The instance manager's view now holds only the sibling kind.
    const remaining = service.getRecentInstances()
    expect(remaining).toHaveLength(2)
    expect(remaining[0].kind).toBe("cloud-org")
    expect(remaining[0].bundleName).toBe("acme-org")

    // The persisted recent list matches the manager exactly.
    const stored = persistedRecent()
    expect(stored).toHaveLength(2)
    expect(stored.map((i) => i.kind).sort()).toEqual(["cloud-org", "vendored"])
    expect(stored.some((i) => i.kind === "on-prem")).toBe(false)
  })

  it("refuses to remove a built-in vendored instance and leaves the list intact", async () => {
    const vendored = makeInstance({
      kind: "vendored",
      serverUrl: "app://hoppscotch",
      bundleName: "Hoppscotch",
    })
    ;(service as unknown as { recentInstances$: { next: (v: Instance[]) => void } })
      .recentInstances$.next([vendored])

    const result = await service.removeInstance(vendored)

    expect(result.success).toBe(false)
    expect(removeMock).not.toHaveBeenCalled()
    expect(service.getRecentInstances()).toHaveLength(1)
  })

  it("maintains most-recent-first ordering and the ten-entry cap", async () => {
    const entries = Array.from({ length: 12 }, (_, index) =>
      makeInstance({
        serverUrl: `https://host-${index}.example.com/desktop-app-server`,
        lastUsed: new Date(2026, 0, index + 1).toISOString(),
      })
    )

    for (const entry of entries) {
      await run(
        (
          service as unknown as {
            addToRecentInstancesTE: (
              i: Instance
            ) => () => Promise<{ _tag: string; right?: Instance[] }>
          }
        ).addToRecentInstancesTE(entry)
      )
    }

    const list = service.getRecentInstances()
    // Twelve user entries plus the seeded vendored one; the cap trims the
    // whole list to ten, dropping the two stalest user entries.
    expect(list).toHaveLength(10)
    expect(list[0].serverUrl).toBe(
      "https://host-11.example.com/desktop-app-server"
    )
    const timestamps = list.map((i) => new Date(i.lastUsed).getTime())
    expect(timestamps).toEqual([...timestamps].sort((a, b) => b - a))
    expect(persistedRecent()).toHaveLength(10)
  })

  it("deduplicates a repeat join of the same compound identity in place", async () => {
    const first = makeInstance({ version: "1.0.0" })
    const again = makeInstance({ version: "2.0.0", displayName: "Renamed" })

    const add = (instance: Instance) =>
      run(
        (
          service as unknown as {
            addToRecentInstancesTE: (
              i: Instance
            ) => () => Promise<{ _tag: string; right?: Instance[] }>
          }
        ).addToRecentInstancesTE(instance)
      )

    await add(first)
    await add(again)

    const list = service.getRecentInstances()
    // One deduped on-prem entry alongside the seeded vendored entry.
    expect(list).toHaveLength(2)
    const onPremEntry = list.find((i) => i.kind === "on-prem")!
    expect(onPremEntry.version).toBe("2.0.0")
    expect(onPremEntry.displayName).toBe("Renamed")
  })
})
