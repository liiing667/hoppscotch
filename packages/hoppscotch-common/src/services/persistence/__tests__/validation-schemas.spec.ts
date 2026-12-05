import { GQL_REQ_SCHEMA_VERSION } from "@hoppscotch/data"
import { describe, expect, it } from "vitest"

import { getDefaultRESTRequest } from "~/helpers/rest/default"

import { WORKSPACE_TABS_STATE_SCHEMA } from "../validation-schemas"

const originalRequest = {
  v: "1",
  name: "Stamped GQL",
  url: "https://echo.hoppscotch.io/graphql",
  headers: [],
  query: "query Hello { method }",
  variables: "{}",
  auth: { authType: "none", authActive: true },
}

const example = (stamps: Record<string, string | null>) => ({
  name: "example",
  code: 200,
  status: "OK",
  headers: [],
  body: "{}",
  originalRequest,
  ...stamps,
})

describe("WORKSPACE_TABS_STATE_SCHEMA — gql-request branch", () => {
  it("round-trips a gql-request doc with scripts, stamped examples, and the new option tabs", () => {
    const state = {
      lastActiveTabID: "gql-tab-1",
      orderedDocs: [
        {
          tabID: "gql-tab-1",
          doc: {
            type: "gql-request",
            request: {
              v: GQL_REQ_SCHEMA_VERSION,
              name: "Stamped GQL",
              url: "https://echo.hoppscotch.io/graphql",
              headers: [],
              query: "query Hello { method }",
              variables: "{}",
              auth: { authType: "none", authActive: true },
              description: null,
              responses: {
                exact: example({
                  operationName: "Hello",
                  operationType: "query",
                }),
                // Wildcard stamp — the mock server canonicalizes it as null;
                // a null stamp must parse, not wipe the responses record
                wildcard: example({
                  operationName: null,
                  operationType: "query",
                }),
              },
              preRequestScript: 'pw.env.set("a", "b")',
              testScript: 'pw.test("t", () => {})',
            },
            isDirty: false,
            optionTabPreference: "tests",
            testResults: null,
            response: null,
          },
        },
      ],
    }

    const result = WORKSPACE_TABS_STATE_SCHEMA.safeParse(state)
    expect(result.success).toBe(true)
    if (result.success) {
      const doc = result.data.orderedDocs[0].doc
      if (doc.type === "gql-request") {
        expect(doc.request.preRequestScript).toBe('pw.env.set("a", "b")')
        expect(doc.request.testScript).toBe('pw.test("t", () => {})')
        expect(Object.keys(doc.request.responses ?? {})).toEqual([
          "exact",
          "wildcard",
        ])
        expect(doc.optionTabPreference).toBe("tests")
      } else {
        throw new Error("expected a gql-request doc")
      }
    }
  })
})

describe("WORKSPACE_TABS_STATE_SCHEMA — workspace identity", () => {
  const gqlDoc = {
    type: "gql-request" as const,
    request: {
      v: GQL_REQ_SCHEMA_VERSION,
      name: "Team GQL",
      url: "https://team.example/graphql",
      headers: [],
      query: "query Team { id name }",
      variables: "{}",
      auth: { authType: "none", authActive: true },
    },
    isDirty: false,
    response: null,
  }

  it("accepts snapshot-level and per-tab team identity", () => {
    const state = {
      lastActiveTabID: "team-tab-1",
      workspace: {
        type: "team",
        teamID: "team-1",
        teamName: "Acme Team",
        role: "OWNER",
      },
      orderedDocs: [
        {
          tabID: "team-tab-1",
          workspaceHandle: {
            type: "team",
            teamID: "team-1",
            teamName: "Acme Team",
            role: "OWNER",
          },
          protocolDrafts: {
            rest: {
              isDirty: true,
              request: getDefaultRESTRequest(),
            },
          },
          doc: gqlDoc,
        },
      ],
    }

    const result = WORKSPACE_TABS_STATE_SCHEMA.safeParse(state)
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.workspace).toEqual(state.workspace)
      expect(result.data.orderedDocs[0].workspaceHandle).toEqual(
        state.orderedDocs[0].workspaceHandle
      )
      expect(result.data.orderedDocs[0].protocolDrafts?.rest?.isDirty).toBe(true)
    }
  })

  it("accepts old snapshots without workspace identity", () => {
    const state = {
      lastActiveTabID: "legacy-tab",
      orderedDocs: [
        {
          tabID: "legacy-tab",
          doc: gqlDoc,
        },
      ],
    }

    const result = WORKSPACE_TABS_STATE_SCHEMA.safeParse(state)
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.workspace).toBeUndefined()
      expect(result.data.orderedDocs[0].workspaceHandle).toBeUndefined()
    }
  })

  it("rejects a team identity without a teamID", () => {
    const state = {
      lastActiveTabID: "bad-tab",
      workspace: { type: "team", teamName: "Broken" },
      orderedDocs: [{ tabID: "bad-tab", doc: gqlDoc }],
    }

    const result = WORKSPACE_TABS_STATE_SCHEMA.safeParse(state)
    expect(result.success).toBe(false)
  })
})
