export type EnvironmentCreateInput = {
  name: string
  variables: string
}

export type EnvironmentUpdateInput = {
  name: string
  variables: string
}

export type EnvironmentCreateOutcome =
  | {
      type: "created"
      id: string
    }
  | {
      type: "failed"
      error?: unknown
    }

export type EnvironmentOperationKind = "update" | "delete"

export type EnvironmentOperationSkipReason =
  | "create_failed"
  | "operation_failed"
  | "cancelled"
  | "not_pending"

export type EnvironmentOperationResult =
  | {
      status: "executed"
      id: string
      operation: EnvironmentOperationKind
    }
  | {
      status: "skipped"
      id: string
      operation: EnvironmentOperationKind
      reason: EnvironmentOperationSkipReason
    }

export type EnvironmentOperationQueueAdapters = {
  createEnvironment: (
    input: EnvironmentCreateInput
  ) => Promise<EnvironmentCreateOutcome>
  updateEnvironment: (
    id: string,
    input: EnvironmentUpdateInput
  ) => Promise<unknown>
  deleteEnvironment: (id: string) => Promise<unknown>
  onCreated?: (tempId: string, backendId: string) => void
  onCreateFailed?: (tempId: string, error?: unknown) => void
  onCancelled?: (tempId: string) => void
}

type QueuedOperation = {
  type: EnvironmentOperationKind
  input?: EnvironmentUpdateInput
  resolve: (result: EnvironmentOperationResult) => void
}

type CreationEntry = {
  tempId: string
  input: EnvironmentCreateInput
  state: "creating" | "ready" | "failed" | "cancelled"
  backendId?: string
  queue: QueuedOperation[]
  draining: boolean
}

const settledResult = (
  entry: CreationEntry,
  operation: EnvironmentOperationKind,
  reason: EnvironmentOperationSkipReason
): EnvironmentOperationResult => ({
  status: "skipped",
  id: entry.backendId ?? entry.tempId,
  operation,
  reason,
})

/**
 * Serialises operations that target an environment while its create mutation
 * is still in flight.
 *
 * The store is optimistic: it inserts the environment under a temporary id
 * immediately, before the backend exists. Renames/updates/deletes issued in
 * that window must therefore wait for the real backend id. Queuing them (as
 * opposed to sending the temporary id or simply dropping the delete) makes the
 * local editor and every other client converge on the same backend state.
 */
export class EnvironmentOperationQueue {
  private readonly entries = new Map<string, CreationEntry>()
  private readonly adapters: EnvironmentOperationQueueAdapters

  constructor(adapters: EnvironmentOperationQueueAdapters) {
    this.adapters = adapters
  }

  hasEntry(tempId: string) {
    return this.entries.has(tempId)
  }

  async startCreate(tempId: string, input: EnvironmentCreateInput) {
    if (this.entries.has(tempId)) return

    const entry: CreationEntry = {
      tempId,
      input,
      state: "creating",
      queue: [],
      draining: false,
    }

    this.entries.set(tempId, entry)

    await this.runCreate(entry)
  }

  update(tempId: string, input: EnvironmentUpdateInput) {
    return this.enqueue(tempId, "update", input)
  }

  delete(tempId: string) {
    return this.enqueue(tempId, "delete")
  }

  /**
   * Cancels an optimistic create. If the backend request has already reached
   * the server, a successful response is deleted immediately so cancellation
   * still converges to an empty backend, editor and second window.
   */
  cancel(tempId: string) {
    const entry = this.entries.get(tempId)
    if (!entry) return Promise.resolve()

    if (entry.state === "creating") {
      entry.state = "cancelled"
      this.skipQueued(entry, "cancelled")
      this.adapters.onCancelled?.(tempId)
      return Promise.resolve()
    }

    if (entry.state === "ready") {
      entry.state = "cancelled"
      this.skipQueued(entry, "cancelled")
      this.adapters.onCancelled?.(tempId)
      void this.deleteBackendEnvironment(entry)
    }

    return Promise.resolve()
  }

  private enqueue(
    tempId: string,
    type: EnvironmentOperationKind,
    input?: EnvironmentUpdateInput
  ): Promise<EnvironmentOperationResult> {
    const entry = this.entries.get(tempId)

    if (!entry) {
      return Promise.resolve({
        status: "skipped",
        id: tempId,
        operation: type,
        reason: "not_pending",
      })
    }

    if (entry.state === "failed" || entry.state === "cancelled") {
      return Promise.resolve(
        settledResult(
          entry,
          type,
          entry.state === "failed" ? "create_failed" : "cancelled"
        )
      )
    }

    const result = new Promise<EnvironmentOperationResult>((resolve) => {
      entry.queue.push({ type, input, resolve })
    })

    if (entry.state === "ready") {
      void this.drain(entry)
    }

    return result
  }

  private async runCreate(entry: CreationEntry) {
    let outcome: EnvironmentCreateOutcome

    try {
      outcome = await this.adapters.createEnvironment(entry.input)
    } catch (error) {
      outcome = { type: "failed", error }
    }

    if (entry.state === "cancelled") {
      if (outcome.type === "created") {
        entry.backendId = outcome.id
        await this.deleteBackendEnvironment(entry)
      }

      this.skipQueued(entry, "cancelled")
      return
    }

    if (outcome.type === "failed") {
      entry.state = "failed"
      this.skipQueued(entry, "create_failed")
      this.adapters.onCreateFailed?.(entry.tempId, outcome.error)
      return
    }

    entry.backendId = outcome.id
    entry.state = "ready"
    this.adapters.onCreated?.(entry.tempId, outcome.id)

    await this.drain(entry)
  }

  private async drain(entry: CreationEntry) {
    if (entry.draining || entry.state !== "ready" || !entry.backendId) return

    const backendId = entry.backendId
    entry.draining = true

    try {
      while (entry.queue.length > 0 && entry.state === "ready") {
        const queued = entry.queue.shift()!

        try {
          if (queued.type === "update") {
            await this.adapters.updateEnvironment(backendId, queued.input!)
          } else {
            await this.adapters.deleteEnvironment(backendId)
          }

          queued.resolve({
            status: "executed",
            id: backendId,
            operation: queued.type,
          })
        } catch {
          // Keep draining: in particular, a failed update must not strand a
          // queued delete and leave the newly-created backend environment.
          queued.resolve({
            status: "skipped",
            id: backendId,
            operation: queued.type,
            reason: "operation_failed",
          })
        }
      }
    } finally {
      entry.draining = false
    }
  }

  private skipQueued(
    entry: CreationEntry,
    reason: EnvironmentOperationSkipReason
  ) {
    const queued = entry.queue.splice(0)
    queued.forEach((operation) =>
      operation.resolve(settledResult(entry, operation.type, reason))
    )
  }

  private async deleteBackendEnvironment(entry: CreationEntry) {
    if (!entry.backendId) return

    try {
      await this.adapters.deleteEnvironment(entry.backendId)
    } catch {
      // Cancellation is best-effort after the create request was already sent.
    }
  }
}
