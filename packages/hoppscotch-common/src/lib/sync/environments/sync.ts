import {
  deleteEnvironment as deleteLocalEnvironment,
  environmentsStore,
  getGlobalVariableID,
  removeDuplicateEntry,
} from "~/newstore/environments"
import { getSettingSubject, settingsStore } from "~/newstore/settings"

import * as E from "fp-ts/Either"

import { Environment } from "@hoppscotch/data"
import { stripClientLocalValuesForWire } from "~/helpers/clientLocalVariables"
import { getService } from "~/modules/dioc"
import { CurrentValueService } from "~/services/current-environment-value.service"
import { SecretEnvironmentService } from "~/services/secret-environment.service"
import {
  getSyncInitFunction,
  runDispatchWithOutSyncing,
  StoreSyncDefinitionOf,
} from ".."
import { createMapper } from "../mapper"
import { platform } from "~/platform"
import { EnvironmentOperationQueue } from "./environment-operation-queue"
import {
  clearGlobalEnvironmentVariables,
  createUserEnvironment,
  deleteUserEnvironment,
  updateUserEnvironment,
} from "./api"

export const environmentsMapper = createMapper<number, string>()
export const globalEnvironmentMapper = createMapper<number, string>()

const secretEnvironmentService = getService(SecretEnvironmentService)
const currentEnvironmentValueService = getService(CurrentValueService)

function rollbackOptimisticEnvironment(tempId: string) {
  const localIndex = environmentsStore.value.environments.findIndex(
    (environment) => environment.id === tempId
  )

  if (localIndex !== -1) {
    runDispatchWithOutSyncing(() => {
      deleteLocalEnvironment(localIndex, tempId)
    })
  }

  secretEnvironmentService.deleteSecretEnvironment(tempId)
  currentEnvironmentValueService.deleteEnvironment(tempId)
}

const environmentOperations = new EnvironmentOperationQueue({
  async createEnvironment({ name, variables }) {
    const res = await createUserEnvironment(name, variables)

    return E.isRight(res)
      ? {
          type: "created",
          id: res.right.createUserEnvironment.id,
        }
      : {
          type: "failed",
          error: res.left,
        }
  },
  async updateEnvironment(id, { name, variables }) {
    const res = await updateUserEnvironment(id, name, variables)()
    if (E.isLeft(res)) throw res.left
  },
  async deleteEnvironment(id) {
    const res = await deleteUserEnvironment(id)()
    if (E.isLeft(res)) throw res.left
  },
  onCreated(tempId, backendId) {
    const localIndex = environmentsStore.value.environments.findIndex(
      (environment) => environment.id === tempId
    )

    secretEnvironmentService.updateSecretEnvironmentID(tempId, backendId)
    currentEnvironmentValueService.updateEnvironmentID(tempId, backendId)

    // The optimistic row may already be gone (create-then-delete). Only
    // migrate the id when the row is still present; queued deletes still run
    // against `backendId`, so the backend row is not orphaned.
    if (localIndex !== -1) {
      environmentsStore.value.environments[localIndex].id = backendId
      removeDuplicateEntry(backendId)
    }
  },
  onCreateFailed(tempId, error) {
    // Roll back the optimistic row so the editor converges with the backend
    // (and with any other window reading the authoritative state).
    rollbackOptimisticEnvironment(tempId)
    console.error("[createEnvironment] backend rejected create", error)
  },
  onCancelled(tempId) {
    rollbackOptimisticEnvironment(tempId)
  },
})

const stringifyVariables = (variables: Environment["variables"] | undefined) =>
  JSON.stringify(stripClientLocalValuesForWire(variables ?? []))

const updateEnvironmentThroughQueue = (
  environmentID: string,
  name: string,
  variables: Environment["variables"] | undefined
) => {
  const input = {
    name,
    variables: stringifyVariables(variables),
  }

  if (environmentOperations.hasEntry(environmentID)) {
    void environmentOperations.update(environmentID, input)
    return
  }

  void updateUserEnvironment(environmentID, input.name, input.variables)()
}

export const storeSyncDefinition: StoreSyncDefinitionOf<
  typeof environmentsStore
> = {
  async createEnvironment({ name, variables, envID }) {
    const tempId =
      envID ??
      environmentsStore.value.environments[
        environmentsStore.value.environments.length - 1
      ]?.id

    if (!tempId) return

    await environmentOperations.startCreate(tempId, {
      name,
      variables: stringifyVariables(variables),
    })
  },
  async appendEnvironments({ envs }) {
    // `appendEnvironments` is a public store API, so strip here as well as in
    // the import callers that normally pre-strip.
    await Promise.all(
      envs.map((env: Environment) =>
        environmentOperations.startCreate(env.id, {
          name: env.name,
          variables: stringifyVariables(env.variables),
        })
      )
    )
  },
  async duplicateEnvironment({ envIndex, envID }) {
    const duplicateEnvironment = envID
      ? environmentsStore.value.environments.find(
          (environment) => environment.id === envID
        )
      : envIndex >= 0
        ? environmentsStore.value.environments[
            environmentsStore.value.environments.length - 1
          ]
        : undefined

    if (!duplicateEnvironment?.id) return

    await environmentOperations.startCreate(duplicateEnvironment.id, {
      name: duplicateEnvironment.name,
      variables: stringifyVariables(duplicateEnvironment.variables),
    })
  },
  updateEnvironment({ envIndex, updatedEnv }) {
    const environmentID =
      environmentsStore.value.environments[envIndex]?.id ?? updatedEnv.id

    if (!environmentID) return

    updateEnvironmentThroughQueue(
      environmentID,
      updatedEnv.name,
      updatedEnv.variables
    )
  },
  renameEnvironment({ envIndex, newName }) {
    const environment = environmentsStore.value.environments[envIndex]
    if (!environment?.id) return

    updateEnvironmentThroughQueue(
      environment.id,
      newName,
      environment.variables
    )
  },
  async deleteEnvironment({ envID }) {
    if (!envID) return

    if (environmentOperations.hasEntry(envID)) {
      await environmentOperations.delete(envID)
      return
    }

    await deleteUserEnvironment(envID)()
  },
  setGlobalVariables({ entries }) {
    const backendId = getGlobalVariableID()
    if (backendId) {
      // Bail on malformed input — syncing the dispatcher-coerced `[]`
      // would clear backend globals irreversibly. Leaving FE/BE desynced
      // is recoverable (reload re-hydrates from backend), data loss is
      // not. The dispatcher's coerce only protects FE state.
      const variables = entries?.variables
      if (!Array.isArray(variables)) {
        console.error(
          "[setGlobalVariables] unexpected variables shape, skipping sync"
        )
        return
      }
      const payload = JSON.stringify({
        v: 2,
        variables: stripClientLocalValuesForWire(variables),
      })
      // Feature-detect a platform-provided global-env updater. Newer
      // backends (cloud) split the global update into a dedicated
      // mutation and reject `updateUserEnvironment` for global ids with
      // `user_environment/env_does_not_exist`; older / selfhost backends
      // still accept the unified mutation with an empty `name`.
      const platformUpdate =
        platform.sync?.environment?.updateUserGlobalEnvironment
      if (platformUpdate) {
        platformUpdate(backendId, payload)
      } else {
        updateUserEnvironment(backendId, "", payload)()
      }
    }
  },
  clearGlobalVariables() {
    const backendId = getGlobalVariableID()

    if (backendId) {
      clearGlobalEnvironmentVariables(backendId)
    }

    // Flush "Global" entries so a later add doesn't alias stale `varIndex`.
    secretEnvironmentService.addSecretEnvironment("Global", [])
    currentEnvironmentValueService.addEnvironment("Global", [])
  },
}

export const environnmentsSyncer = getSyncInitFunction(
  environmentsStore,
  storeSyncDefinition,
  () => settingsStore.value.syncEnvironments,
  getSettingSubject("syncEnvironments")
)
