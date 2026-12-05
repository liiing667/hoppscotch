import { describe, expect, it } from "vitest"

import {
  inferLegacyTabWorkspace,
  migrateWorkspaceTabsSnapshot,
  normalizeWorkspaceIdentity,
} from "../workspace-tab-migration"

const legacyTeamSnapshot = () => ({
  lastActiveTabID: "tab-team-1",
  orderedDocs: [
    {
      tabID: "tab-team-1",
      protocolDrafts: {
        gql: {
          isDirty: true,
          request: { name: "GraphQL draft", query: "{ hello }" },
        },
      },
      doc: {
        type: "request",
        isDirty: true,
        response: { status: 200, body: "old response" },
        request: {
          v: "1",
          name: "Team request",
          method: "GET",
          endpoint: "https://team.example/requests/1",
        },
        saveContext: {
          originLocation: "team-collection",
          requestID: "team-request-1",
        },
      },
    },
    {
      tabID: "tab-personal-2",
      doc: {
        type: "request",
        isDirty: false,
        request: {
          v: "1",
          name: "Personal request",
          method: "GET",
          endpoint: "https://personal.example/requests/2",
        },
      },
    },
  ],
})

describe("workspace-tab-migration", () => {
  it("reconstructs a team scope from REMEMBERED_TEAM_ID and stamps the snapshot and every tab", () => {
    const snapshot = legacyTeamSnapshot()

    const result = migrateWorkspaceTabsSnapshot<any>(
      snapshot,
      "team-remembered-1"
    )

    expect(result.changed).toBe(true)
    expect(result.workspace).toEqual({
      type: "team",
      teamID: "team-remembered-1",
      teamName: "",
      role: null,
    })
    expect(result.state.workspace).toEqual(result.workspace)
    expect(result.state.orderedDocs.every((entry) => entry.workspaceHandle)).toBe(
      true
    )
    expect(result.state.orderedDocs[0].workspaceHandle).toEqual(result.workspace)

    // Existing draft and response-cleanup fields are untouched.
    expect(result.state.orderedDocs[0].protocolDrafts).toEqual(
      snapshot.orderedDocs[0].protocolDrafts
    )
    expect(result.state.orderedDocs[0].doc.response).toEqual({
      status: 200,
      body: "old response",
    })
    expect(result.state.orderedDocs[0].doc.request).toEqual(
      snapshot.orderedDocs[0].doc.request
    )
  })

  it("uses an explicit teamID in the active tab's team save context as a fallback", () => {
    const snapshot = legacyTeamSnapshot()
    snapshot.orderedDocs[0].doc.saveContext.teamID = "team-context-1"

    const workspace = inferLegacyTabWorkspace(snapshot)

    expect(workspace).toEqual({
      type: "team",
      teamID: "team-context-1",
      teamName: "",
      role: null,
    })

    const result = migrateWorkspaceTabsSnapshot<any>(snapshot)
    expect(result.state.workspace.teamID).toBe("team-context-1")
    expect(result.state.orderedDocs[1].workspaceHandle.teamID).toBe(
      "team-context-1"
    )
  })

  it("preserves explicit per-tab workspace identity and does not rebrand mixed tabs", () => {
    const snapshot = {
      lastActiveTabID: "tab-team",
      workspace: {
        type: "team",
        teamID: "team-current",
        teamName: "Current Team",
        role: "OWNER",
      },
      orderedDocs: [
        {
          tabID: "tab-team",
          workspaceHandle: {
            type: "team",
            teamID: "team-current",
            teamName: "Current Team",
            role: "OWNER",
          },
          doc: { type: "request", request: { name: "Team" }, isDirty: false },
        },
        {
          tabID: "tab-personal",
          workspaceHandle: { type: "personal" },
          doc: { type: "request", request: { name: "Personal" }, isDirty: false },
        },
      ],
    }

    const result = migrateWorkspaceTabsSnapshot(snapshot)

    expect(result.changed).toBe(false)
    expect(result.state).toBe(snapshot)
    expect(result.state.orderedDocs[1].workspaceHandle).toEqual({
      type: "personal",
    })
  })

  it("leaves snapshots without any workspace evidence unchanged", () => {
    const snapshot = {
      lastActiveTabID: "tab-1",
      orderedDocs: [
        {
          tabID: "tab-1",
          doc: { type: "request", request: { name: "Personal" }, isDirty: false },
        },
      ],
    }

    const result = migrateWorkspaceTabsSnapshot(snapshot)

    expect(result.changed).toBe(false)
    expect(result.state).toBe(snapshot)
    expect(inferLegacyTabWorkspace(snapshot)).toBeUndefined()
  })

  it("normalizes serialized team identity with missing display metadata", () => {
    expect(
      normalizeWorkspaceIdentity({
        type: "team",
        teamID: "team-1",
      })
    ).toEqual({ type: "team", teamID: "team-1", teamName: "", role: null })

    expect(
      normalizeWorkspaceIdentity({
        type: "team",
        teamID: "team-1",
        teamName: "Acme",
        role: "EDITOR",
      })
    ).toEqual({
      type: "team",
      teamID: "team-1",
      teamName: "Acme",
      role: "EDITOR",
    })

    expect(normalizeWorkspaceIdentity({ type: "team", teamID: "" })).toBeUndefined()
    expect(normalizeWorkspaceIdentity({ type: "unknown" })).toBeUndefined()
  })

  it("is idempotent after migration", () => {
    const migrated = migrateWorkspaceTabsSnapshot<any>(
      legacyTeamSnapshot(),
      "team-remembered-1"
    ).state

    const secondPass = migrateWorkspaceTabsSnapshot<any>(
      migrated,
      "team-remembered-1"
    )
    expect(secondPass.changed).toBe(false)
    expect(secondPass.state).toBe(migrated)
  })
})
