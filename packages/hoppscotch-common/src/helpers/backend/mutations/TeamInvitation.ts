import { pipe } from "fp-ts/function"
import * as TE from "fp-ts/TaskEither"
import { platform } from "~/platform"
import { runMutation } from "../GQLClient"
import {
  ResendTeamInvitationDocument,
  ResendTeamInvitationMutation,
  ResendTeamInvitationMutationVariables,
  RevokeTeamInvitationDocument,
  RevokeTeamInvitationMutation,
  RevokeTeamInvitationMutationVariables,
  TeamAccessRole,
} from "../graphql"
import { Email } from "../types/Email"

export type CreateTeamInvitationErrors =
  | "invalid/email"
  | "team/invalid_id"
  | "team/member_not_found"
  | "team_invite/already_member"
  | "team_invite/member_has_invite"
  | "user/not_found"
  | "legacy_workspace/migration_in_progress"

type RevokeTeamInvitationErrors =
  | "team/not_required_role"
  | "team_invite/no_invite_found"
  | "team_invite/state_changed"

type AcceptTeamInvitationErrors =
  | "team_invite/no_invite_found"
  | "team_invite/already_member"
  | "team_invite/email_do_not_match"
  | "legacy_workspace/migration_in_progress"

export const createTeamInvitation = (
  inviteeEmail: Email,
  inviteeRole: TeamAccessRole,
  teamID: string
) => {
  return pipe(
    platform.backend.createTeamInvitation<CreateTeamInvitationErrors>(
      inviteeEmail,
      inviteeRole,
      teamID
    ),
    TE.map((x) => x.createTeamInvitation)
  )
}

export const revokeTeamInvitation = (inviteID: string, version?: number) =>
  runMutation<
    RevokeTeamInvitationMutation,
    RevokeTeamInvitationMutationVariables,
    RevokeTeamInvitationErrors
  >(RevokeTeamInvitationDocument, {
    inviteID,
    version,
  })

export const resendTeamInvitation = (inviteID: string) =>
  runMutation<
    ResendTeamInvitationMutation,
    ResendTeamInvitationMutationVariables,
    "team_invite/no_invite_found"
  >(ResendTeamInvitationDocument, {
    inviteID,
  })

export const acceptTeamInvitation = (inviteID: string, version?: number) =>
  platform.backend.acceptTeamInvitation<AcceptTeamInvitationErrors>(
    inviteID,
    version
  )
