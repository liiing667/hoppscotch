import { right } from "fp-ts/Either"

// In-memory stand-in for the Tauri-backed shared store. The instance service
// persists the recent list and connection state through this facade.
const memory = new Map<string, Map<string, unknown>>()

const bucket = (namespace: string) => {
  if (!memory.has(namespace)) memory.set(namespace, new Map())
  return memory.get(namespace)!
}

export const Store = {
  init: async () => right(undefined),
  set: async (namespace: string, key: string, value: unknown) => {
    bucket(namespace).set(key, value)
    return right(undefined)
  },
  get: async <T>(namespace: string, key: string) =>
    right(bucket(namespace).get(key) as T | undefined),
  remove: async (namespace: string, key: string) => {
    bucket(namespace).delete(key)
    return right(true)
  },
  clear: async (namespace?: string) => {
    if (namespace) memory.delete(namespace)
    else memory.clear()
    return right(undefined)
  },
  has: async (namespace: string, key: string) =>
    right(bucket(namespace).has(key)),
  listNamespaces: async () => right([...memory.keys()]),
  listKeys: async (namespace: string) =>
    right([...bucket(namespace).keys()]),
  watch: async () => ({ on: () => () => undefined }),
}

export const __resetStore = () => memory.clear()
export const __peek = <T>(namespace: string, key: string): T | undefined =>
  bucket(namespace).get(key) as T | undefined
