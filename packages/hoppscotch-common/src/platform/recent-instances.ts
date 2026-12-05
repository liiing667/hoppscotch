import type { Instance } from "./instance"

/**
 * Compound identity of a recent-instances entry.
 *
 * A single server URL can host more than one instance kind — for example a
 * self-hosted `on-prem` server and a `cloud-org` tenant on the same host.
 * Every read-modify-write over the recent list therefore has to key on both
 * fields. Keying on `serverUrl` alone made one removal wipe every instance
 * kind registered against a shared server, and made concurrent joins of
 * different kinds collapse onto one record.
 */
export type InstanceIdentity = Pick<Instance, "kind" | "serverUrl">

export const MAX_RECENT_INSTANCES = 10

export const getInstanceIdentity = (instance: InstanceIdentity): string =>
  `${instance.kind}::${instance.serverUrl}`

export const isSameInstanceIdentity = (
  a: InstanceIdentity,
  b: InstanceIdentity
): boolean => getInstanceIdentity(a) === getInstanceIdentity(b)

/**
 * Applies the recent-list invariants to a raw list:
 * - at most one entry per compound kind+serverUrl identity,
 * - most-recent-first ordering by `lastUsed`,
 * - capped at `maxRecentInstances` (default ten).
 *
 * On a duplicate identity the earliest occurrence in the input wins; callers
 * prepend fresh entries before calling this, so the surviving entry is the
 * freshest one.
 */
export const normalizeRecentInstances = (
  instances: Instance[],
  maxRecentInstances: number = MAX_RECENT_INSTANCES
): Instance[] => {
  const seen = new Set<string>()
  const deduplicated: Instance[] = []

  for (const instance of instances) {
    const identity = getInstanceIdentity(instance)
    if (seen.has(identity)) continue
    seen.add(identity)
    deduplicated.push(instance)
  }

  return deduplicated
    .sort(
      (a, b) =>
        new Date(b.lastUsed).getTime() - new Date(a.lastUsed).getTime()
    )
    .slice(0, maxRecentInstances)
}

/**
 * Builds the next recent-list state when `instance` joins (or re-joins) the
 * list. A repeat join of the same compound identity refreshes that single
 * entry in place with a fresh `lastUsed`; a different kind on the same URL
 * becomes its own record. The returned list already satisfies every
 * invariant in {@link normalizeRecentInstances}.
 */
export const mergeRecentInstance = (
  current: Instance[],
  instance: Instance,
  now: string = new Date().toISOString(),
  maxRecentInstances: number = MAX_RECENT_INSTANCES
): Instance[] => {
  const incoming: Instance = { ...instance, lastUsed: now }
  const alreadyTracked = current.some((i) =>
    isSameInstanceIdentity(i, incoming)
  )

  const merged = alreadyTracked
    ? current.map((i) => (isSameInstanceIdentity(i, incoming) ? incoming : i))
    : [incoming, ...current]

  return normalizeRecentInstances(merged, maxRecentInstances)
}

/**
 * Returns the list with exactly one compound identity removed. Entries of a
 * different kind on the same server URL are preserved. Vendored entries are
 * never removed by this helper: they are built-in and must survive every
 * caller-driven removal.
 */
export const removeRecentInstanceByIdentity = (
  current: Instance[],
  target: InstanceIdentity
): Instance[] =>
  current.filter(
    (i) => i.kind === "vendored" || !isSameInstanceIdentity(i, target)
  )

/**
 * Refreshes mutable metadata (version, bundle name, last-used timestamp) on
 * exactly one compound identity. Other entries, including another kind on the
 * same server URL, are untouched. An unknown identity is a no-op rather than
 * an implicit insert.
 */
export const refreshRecentInstanceMetadata = (
  current: Instance[],
  patch: InstanceIdentity &
    Partial<Pick<Instance, "version" | "bundleName">>,
  now: string = new Date().toISOString()
): Instance[] =>
  current.map((i) =>
    isSameInstanceIdentity(i, patch)
      ? {
          ...i,
          ...(patch.version !== undefined ? { version: patch.version } : {}),
          ...(patch.bundleName !== undefined
            ? { bundleName: patch.bundleName }
            : {}),
          lastUsed: now,
        }
      : i
  )
