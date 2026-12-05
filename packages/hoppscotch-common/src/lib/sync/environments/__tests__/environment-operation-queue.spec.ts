import { describe, expect, test, vi } from "vitest"
import { EnvironmentOperationQueue } from "../environment-operation-queue"

type Deferred<T> = {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
}

const deferred = <T>(): Deferred<T> => {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void

  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })

  return { promise, resolve, reject }
}

describe("EnvironmentOperationQueue", () => {
  test("replays rename and delete after create using the backend id", async () => {
    const create = deferred<{
      type: "created"
      id: string
    }>()

    const requests: string[] = []
    const created = vi.fn()

    const queue = new EnvironmentOperationQueue({
      createEnvironment: ({ name, variables }) => {
        requests.push(`create:${name}:${variables}`)
        return create.promise
      },
      updateEnvironment: async (id, { name }) => {
        requests.push(`update:${id}:${name}`)
      },
      deleteEnvironment: async (id) => {
        requests.push(`delete:${id}`)
      },
      onCreated: created,
    })

    queue.startCreate("tmp-1", { name: "Original", variables: '["a"]' })
    const rename = queue.update("tmp-1", {
      name: "Renamed",
      variables: '["b"]',
    })
    const remove = queue.delete("tmp-1")

    expect(requests).toEqual(['create:Original:["a"]'])

    create.resolve({ type: "created", id: "backend-1" })

    await expect(rename).resolves.toEqual({
      status: "executed",
      id: "backend-1",
      operation: "update",
    })
    await expect(remove).resolves.toEqual({
      status: "executed",
      id: "backend-1",
      operation: "delete",
    })

    expect(requests).toEqual([
      'create:Original:["a"]',
      'update:backend-1:Renamed',
      "delete:backend-1",
    ])
    expect(created).toHaveBeenCalledWith("tmp-1", "backend-1")
  })

  test("skips queued rename/delete when create fails", async () => {
    const create = deferred<{ type: "failed"; error?: unknown }>()
    const createFailed = vi.fn()
    const update = vi.fn()
    const remove = vi.fn()

    const queue = new EnvironmentOperationQueue({
      createEnvironment: () => create.promise,
      updateEnvironment: update,
      deleteEnvironment: remove,
      onCreateFailed: createFailed,
    })

    queue.startCreate("tmp-2", { name: "Broken", variables: "[]" })
    const rename = queue.update("tmp-2", { name: "Renamed", variables: "[]" })
    const deleteResult = queue.delete("tmp-2")

    create.resolve({ type: "failed", error: "nope" })

    await expect(rename).resolves.toMatchObject({
      status: "skipped",
      reason: "create_failed",
    })
    await expect(deleteResult).resolves.toMatchObject({
      status: "skipped",
      reason: "create_failed",
    })

    expect(update).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(createFailed).toHaveBeenCalledWith("tmp-2", "nope")
  })

  test("cancelling before the create response deletes a committed row", async () => {
    const create = deferred<{ type: "created"; id: string }>()
    const requests: string[] = []

    const queue = new EnvironmentOperationQueue({
      createEnvironment: () => create.promise,
      updateEnvironment: async () => {},
      deleteEnvironment: async (id) => {
        requests.push(id)
      },
    })

    queue.startCreate("tmp-3", { name: "Cancelled", variables: "[]" })
    const remove = queue.delete("tmp-3")

    await queue.cancel("tmp-3")
    create.resolve({ type: "created", id: "backend-3" })

    await expect(remove).resolves.toMatchObject({
      status: "skipped",
      reason: "cancelled",
    })
    await vi.waitFor(() => expect(requests).toEqual(["backend-3"]))
  })
})
