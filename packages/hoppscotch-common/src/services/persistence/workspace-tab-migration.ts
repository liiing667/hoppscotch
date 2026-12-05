import type { TeamWorkspace, Workspace } from "../workspace.service"

type RecordLike = Record<string, unknown>

const TEAM_ROLES = new Set(["EDITOR", "OWNER", "VIEWER"])

const isRecord = (value: unknown): value is RecordLike =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Normalizes the serialized workspace identity used by tab snapshots.
 *
 * Persisted team objects may predate the `teamName`/`role` fields or carry
 * stale values; the switcher resolves the display name and role from the
 * live team list. A missing name is represented as an empty string so the
 * UI can fall back to the localized "Team" label.
 */
export function normalizeWorkspaceIdentity(value: unknown): Workspace | undefined {
  if (!isRecord(value)) return undefined

  if (value.type === "personal") {
    return { type: "personal" }
  }

  if (value.type !== "team" || typeof value.teamID !== "string" || !value.teamID) {
    return undefined
  }

  const role =
    typeof value.role === "string" && TEAM_ROLES.has(value.role)
          ? (value.role as TeamWorkspace["role"])
      : null

  return {
    type: "team",
    teamID: value.teamID,
    teamName: typeof value.teamName === "string" ? value.teamName : "",
    role,
  }
}

const getEntry = (value: unknown): RecordLike | undefined =>
  isRecord(value) ? value : undefined

const getTeamContextTeamID = (entry: RecordLike): string | undefined => {
  const doc = getEntry(entry.doc)
  const saveContext = getEntry(doc?.saveContext)

  if (saveContext?.originLocation !== "team-collection") return undefined
  return typeof saveContext.teamID === "string" && saveContext.teamID
    ? saveContext.teamID
    : undefined
}

/**
 * Finds the workspace that a legacy tab snapshot was opened in.
 *
 * The strongest signals are an explicit snapshot/entry identity (newer data)
 * and the workspace the user last selected (`rememberedTeamID`, persisted in
 * `localState.REMEMBERED_TEAM_ID`). Team save contexts are used as a fallback
 * for snapshots created while the remembered-team record was unavailable.
 */
export function inferLegacyTabWorkspace(
  snapshot: unknown,
  rememberedTeamID?: string | null
): Workspace | undefined {
  const state = getEntry(snapshot)
  if (!state || !Array.isArray(state.orderedDocs)) return undefined

  const explicitSnapshot = normalizeWorkspaceIdentity(state.workspace)
  if (explicitSnapshot) return explicitSnapshot

  const activeTabID =
    typeof state.lastActiveTabID === "string" ? state.lastActiveTabID : undefined
  const entries = state.orderedDocs

  const activeEntry = entries.find(
    (entry) => isRecord(entry) && entry.tabID === activeTabID
  ) as RecordLike | undefined

  const activeHandle = normalizeWorkspaceIdentity(activeEntry?.workspaceHandle)
  if (activeHandle) return activeHandle

  const activeContextTeamID = activeEntry ? getTeamContextTeamID(activeEntry) : undefined
  if (activeContextTeamID) {
    return { type: "team", teamID: activeContextTeamID, teamName: "", role: null }
  }

  for (const entry of entries) {
    const record = getEntry(entry)
    const handle = normalizeWorkspaceIdentity(record?.workspaceHandle)
    if (handle) return handle
  }

  if (typeof rememberedTeamID === "string" && rememberedTeamID) {
    return { type: "team", teamID: rememberedTeamID, teamName: "", role: null }
  }

  for (const entry of entries) {
    const teamID = getTeamContextTeamID(getEntry(entry) ?? {})
    if (teamID) {
      return { type: "team", teamID, teamName: "", role: null }
    }
  }

  return undefined
}

export type WorkspaceTabMigrationResult<T> = {
  state: T
  changed: boolean
  workspace?: Workspace
}

/**
 * Adds workspace identity to a persisted tab snapshot without touching tab
 * documents, protocol drafts, responses, or any other persisted fields.
 *
 * Snapshots that already contain identity are normalized but otherwise left
 * intact. Snapshots with no team/personal evidence remain unchanged so older
 * personal data keeps its exact shape and falls back to the active workspace
 * at load time (which is personal on a fresh boot).
 */
export function migrateWorkspaceTabsSnapshot<T>(
  snapshot: T,
  rememberedTeamID?: string | null
): WorkspaceTabMigrationResult<T> {
  const state = getEntry(snapshot)
  if (!state || !Array.isArray(state.orderedDocs)) {
    return { state: snapshot, changed: false }
  }

  const workspace = inferLegacyTabWorkspace(snapshot, rememberedTeamID)
  if (!workspace) return { state: snapshot, changed: false }

  const existingWorkspace = normalizeWorkspaceIdentity(state.workspace)
  let changed = existingWorkspace?.type !== workspace.type
  if (
    workspace.type === "team" &&
    existingWorkspace?.type === "team" &&
    existingWorkspace.teamID !== workspace.teamID
  ) {
    changed = true
  }

  const orderedDocs = state.orderedDocs.map((rawEntry) => {
    const entry = getEntry(rawEntry)
    if (!entry) return rawEntry

    const existingHandle = normalizeWorkspaceIdentity(entry.workspaceHandle)
    if (existingHandle) {
      // Keep per-tab fidelity for mixed-workspace snapshots. Normalize only
      // malformed-but-recognizable values through the schema later.
      return rawEntry
    }

    changed = true
    return { ...entry, workspaceHandle: workspace }
  })

  if (!changed) {
    return { state: snapshot, changed: false, workspace }
  }

  return {
    state: {
      ...state,
      workspace,
      orderedDocs,
    } as T,
    changed: true,
    workspace,
  }
}
