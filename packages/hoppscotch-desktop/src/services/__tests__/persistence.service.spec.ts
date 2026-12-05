import { beforeEach, describe, expect, it, vi } from "vitest"

import type { Instance } from "@hoppscotch/common/platform/instance"
import { getInstanceIdentity } from "@hoppscotch/common/platform/recent-instances"
import type { StoreResource } from "~/kernel/store-resource"
import {
  addRecentInstance,
  removeRecentInstance,
  updateRecentInstanceMetadata,
} from "~/services/persistence.service"

const makeInstance = (overrides: Partial<Instance>): Instance => ({
  kind: "on-prem",
  serverUrl: "https://acme.example.com/desktop-app-server",
  displayName: "Acme",
  version: "26.11.1",
  lastUsed: "2026-12-01T00:00:00.000Z",
  bundleName: "acme",
  ...overrides,
})

/**
 * In-memory StoreResource double. A configurable delay on `get` makes the
 * read-modify-write race observable: without the service's internal
 * serialization queue, two concurrent adds both read the same pre-update
 * snapshot and the second write wins.
 */
const createInMemoryResource = (readDelayMs = 5) => {
  let value: Instance[] = []
  const writes: Instance[][] = []

  const resource: StoreResource<Instance[]> = {
    get: async () => {
      await new Promise((resolve) => setTimeout(resolve, readDelayMs))
      return value.map((instance) => ({ ...instance }))
    },
    set: async (next: Instance[]) => {
      writes.push(next.map((instance) => ({ ...instance })))
      value = next.map((instance) => ({ ...instance }))
    },
    watch: async () => () => undefined,
  }

  return {
    resource,
    get value() {
      return value
    },
    get writes() {
      return writes
    },
  }
}

describe("getInstanceIdentity", () => {
  it("treats the same kind+serverUrl as one identity", () => {
    const a = makeInstance({})
    const b = makeInstance({ displayName: "Renamed" })

    expect(getInstanceIdentity(a)).toBe(getInstanceIdentity(b))
  })

  it("treats different kinds on the same server URL as distinct identities", () => {
    const onPrem = makeInstance({ kind: "on-prem" })
    const cloudOrg = makeInstance({ kind: "cloud-org" })

    expect(getInstanceIdentity(onPrem)).not.toBe(
      getInstanceIdentity(cloudOrg)
    )
  })
})

describe("addRecentInstance", () => {
  beforeEach(() => {
    vi.useRealTimers()
  })

  it("prepends a new instance and keeps most-recent-first ordering", async () => {
    const { resource } = createInMemoryResource()
    const older = makeInstance({
      serverUrl: "https://older.example.com",
      lastUsed: "2026-11-01T00:00:00.000Z",
    })
    await resource.set([older])

    await addRecentInstance(
      resource,
      makeInstance({ serverUrl: "https://newer.example.com" })
    )

    const result = await resource.get()
    expect(result).toHaveLength(2)
    expect(result[0].serverUrl).toBe("https://newer.example.com")
    expect(new Date(result[0].lastUsed).getTime()).toBeGreaterThan(
      new Date(result[1].lastUsed).getTime()
    )
  })

  it("keeps both entries when two different kinds join the same server URL", async () => {
    const { resource } = createInMemoryResource()

    await addRecentInstance(
      resource,
      makeInstance({ kind: "on-prem", displayName: "Self-hosted" })
    )
    await addRecentInstance(
      resource,
      makeInstance({ kind: "cloud-org", displayName: "Org tenant" })
    )

    const result = await resource.get()
    expect(result).toHaveLength(2)
    expect(result.map((i) => i.kind).sort()).toEqual([
      "cloud-org",
      "on-prem",
    ])
  })

  it("refreshes in place instead of duplicating the same compound identity", async () => {
    const { resource } = createInMemoryResource()

    await addRecentInstance(
      resource,
      makeInstance({ version: "1.0.0" })
    )
    await addRecentInstance(
      resource,
      makeInstance({ version: "2.0.0", displayName: "Acme v2" })
    )

    const result = await resource.get()
    expect(result).toHaveLength(1)
    expect(result[0].version).toBe("2.0.0")
    expect(result[0].displayName).toBe("Acme v2")
  })

  it("preserves both instances when two joins happen near-simultaneously", async () => {
    const { resource } = createInMemoryResource(10)

    // Both calls start before either transaction finishes its store read.
    // Without the serialization queue each would read `[]` and the second
    // write would clobber the first, leaving only the last-joined instance.
    await Promise.all([
      addRecentInstance(
        resource,
        makeInstance({
          kind: "on-prem",
          serverUrl: "https://alpha.example.com",
        })
      ),
      addRecentInstance(
        resource,
        makeInstance({
          kind: "cloud-org",
          serverUrl: "https://beta.example.com",
        })
      ),
    ])

    const result = await resource.get()
    const urls = result.map((i) => i.serverUrl).sort()
    expect(urls).toEqual([
      "https://alpha.example.com",
      "https://beta.example.com",
    ])
  })

  it("enforces the ten-entry cap on top of the ordering invariant", async () => {
    const { resource } = createInMemoryResource(0)

    for (let index = 0; index < 12; index += 1) {
      // Stagger lastUsed so ordering is deterministic regardless of the
      // millisecond-resolution timestamps the helper assigns.
      await addRecentInstance(
        resource,
        makeInstance({
          kind: "on-prem",
          serverUrl: `https://host-${index}.example.com`,
          lastUsed: new Date(2026, 0, index + 1).toISOString(),
        })
      )
    }

    const result = await resource.get()
    expect(result).toHaveLength(10)
    // Most recent first: host-11 joined last and must survive at the head.
    expect(result[0].serverUrl).toBe("https://host-11.example.com")
    expect(result.some((i) => i.serverUrl === "https://host-0.example.com")).toBe(
      false
    )
    expect(result.some((i) => i.serverUrl === "https://host-1.example.com")).toBe(
      false
    )
  })
})

describe("removeRecentInstance", () => {
  it("removes only the matching compound identity and keeps sibling kinds", async () => {
    const { resource } = createInMemoryResource()
    const onPrem = makeInstance({ kind: "on-prem" })
    const cloudOrg = makeInstance({ kind: "cloud-org" })
    await resource.set([onPrem, cloudOrg])

    await removeRecentInstance(resource, onPrem)

    const result = await resource.get()
    expect(result).toHaveLength(1)
    expect(result[0].kind).toBe("cloud-org")
  })

  it("does not touch an entry whose kind differs despite the same server URL", async () => {
    const { resource } = createInMemoryResource()
    const cloudOrg = makeInstance({ kind: "cloud-org" })
    await resource.set([cloudOrg])

    await removeRecentInstance(resource, makeInstance({ kind: "on-prem" }))

    const result = await resource.get()
    expect(result).toHaveLength(1)
    expect(result[0].kind).toBe("cloud-org")
  })

  it("serializes against a concurrent add so neither operation is lost", async () => {
    const { resource } = createInMemoryResource(10)
    const onPrem = makeInstance({ kind: "on-prem" })
    const cloudOrg = makeInstance({ kind: "cloud-org" })
    await resource.set([onPrem, cloudOrg])

    await Promise.all([
      removeRecentInstance(resource, onPrem),
      addRecentInstance(
        resource,
        makeInstance({
          kind: "cloud",
          serverUrl: "https://gamma.example.com",
        })
      ),
    ])

    const result = await resource.get()
    const identities = result.map((i) => getInstanceIdentity(i)).sort()
    expect(identities).toEqual(
      [
        getInstanceIdentity(cloudOrg),
        getInstanceIdentity(
          makeInstance({
            kind: "cloud",
            serverUrl: "https://gamma.example.com",
          })
        ),
      ].sort()
    )
  })

  it("ignores an absent identity without error", async () => {
    const { resource } = createInMemoryResource()
    const cloudOrg = makeInstance({ kind: "cloud-org" })
    await resource.set([cloudOrg])

    await expect(
      removeRecentInstance(resource, makeInstance({ kind: "on-prem" }))
    ).resolves.toBeUndefined()

    expect(await resource.get()).toHaveLength(1)
  })
})

describe("updateRecentInstanceMetadata", () => {
  it("updates only the matching compound identity", async () => {
    const { resource } = createInMemoryResource()
    const onPrem = makeInstance({ kind: "on-prem", version: "1.0.0" })
    const cloudOrg = makeInstance({ kind: "cloud-org", version: "1.0.0" })
    await resource.set([onPrem, cloudOrg])

    await updateRecentInstanceMetadata(resource, {
      ...onPrem,
      version: "2.0.0",
      bundleName: "acme-v2",
    })

    const result = await resource.get()
    const updated = result.find((i) => i.kind === "on-prem")!
    const untouched = result.find((i) => i.kind === "cloud-org")!
    expect(updated.version).toBe("2.0.0")
    expect(updated.bundleName).toBe("acme-v2")
    expect(untouched.version).toBe("1.0.0")
  })

  it("does not insert an entry for an unknown identity", async () => {
    const { resource } = createInMemoryResource()

    await updateRecentInstanceMetadata(resource, makeInstance({}))

    expect(await resource.get()).toEqual([])
  })
})
