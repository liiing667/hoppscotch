import { Injectable } from '@nestjs/common';
import * as O from 'fp-ts/Option';
import * as E from 'fp-ts/Either';
import { PrismaService } from 'src/prisma/prisma.service';
import {
  TeamInvitation as DBTeamInvitation,
  TeamInvitationDeliveryAttempt as DBTeamInvitationDeliveryAttempt,
} from 'src/generated/prisma/client';
import { TeamMember, TeamAccessRole } from 'src/team/team.model';
import { TeamService } from 'src/team/team.service';
import {
  INVALID_EMAIL,
  TEAM_INVALID_ID,
  TEAM_INVITE_ALREADY_MEMBER,
  TEAM_INVITE_EMAIL_DO_NOT_MATCH,
  TEAM_INVITE_MEMBER_HAS_INVITE,
  TEAM_INVITE_NO_INVITE_FOUND,
  TEAM_INVITE_STATE_CHANGED,
  TEAM_MEMBER_NOT_FOUND,
} from 'src/errors';
import {
  InvitationDeliveryAttemptStatus,
  InvitationDeliveryStatus,
  TeamInvitation,
  TeamInvitationDeliveryAttempt,
  TeamInvitationStatus,
} from './team-invitation.model';
import { MailerService } from 'src/mailer/mailer.service';
import { UserService } from 'src/user/user.service';
import { PubSubService } from 'src/pubsub/pubsub.service';
import { validateEmail } from '../utils';
import { AuthUser } from 'src/types/AuthUser';
import { ConfigService } from '@nestjs/config';

class InvitationStateChangedError extends Error {}

@Injectable()
export class TeamInvitationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userService: UserService,
    private readonly teamService: TeamService,
    private readonly mailerService: MailerService,
    private readonly pubsub: PubSubService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Cast a DBTeamInvitation to a TeamInvitation
   * @param dbTeamInvitation database TeamInvitation
   * @returns TeamInvitation model
   */
  private cast(dbTeamInvitation: DBTeamInvitation): TeamInvitation {
    return {
      ...dbTeamInvitation,
      inviteeRole: TeamAccessRole[dbTeamInvitation.inviteeRole],
      status: dbTeamInvitation.status as TeamInvitationStatus,
      deliveryStatus:
        dbTeamInvitation.deliveryStatus as InvitationDeliveryStatus,
    };
  }

  private castDeliveryAttempt(
    attempt: DBTeamInvitationDeliveryAttempt,
  ): TeamInvitationDeliveryAttempt {
    return {
      ...attempt,
      status: attempt.status as InvitationDeliveryAttemptStatus,
    };
  }

  /**
   * Get only the current (ACTIVE) version of an invitation. Terminal records
   * are deliberately hidden from every mutation path so an old accept or
   * revoke link can never revive a completed state transition.
   */
  private async getActiveInvitationRow(
    inviteID: string,
  ): Promise<DBTeamInvitation | null> {
    try {
      const dbInvitation = await this.prisma.teamInvitation.findUniqueOrThrow({
        where: {
          id: inviteID,
        },
      });

      if (dbInvitation.status !== TeamInvitationStatus.ACTIVE) return null;
      return dbInvitation;
    } catch (e) {
      return null;
    }
  }

  /**
   * Get the team invite
   * @param inviteID invite id
   * @returns an Option of team invitation or none
   */
  async getInvitation(inviteID: string) {
    const dbInvitation = await this.getActiveInvitationRow(inviteID);
    if (!dbInvitation) return O.none;

    return O.some(this.cast(dbInvitation));
  }

  /**
   * Get the team invite for an invitee with email and teamID.
   * @param inviteeEmail invitee email
   * @param teamID team id
   * @returns an Either of team invitation for the invitee or error
   */
  async getTeamInviteByEmailAndTeamID(inviteeEmail: string, teamID: string) {
    const isEmailValid = validateEmail(inviteeEmail);
    if (!isEmailValid) return E.left(INVALID_EMAIL);

    try {
      const teamInvite = await this.prisma.teamInvitation.findFirstOrThrow({
        where: {
          inviteeEmail: {
            equals: inviteeEmail,
            mode: 'insensitive',
          },
          teamID,
          status: TeamInvitationStatus.ACTIVE,
        },
      });

      return E.right(teamInvite);
    } catch (e) {
      return E.left(TEAM_INVITE_NO_INVITE_FOUND);
    }
  }

  /**
   * Create a team invitation
   * @param creator creator of the invitation
   * @param teamID team id
   * @param inviteeEmail invitee email
   * @param inviteeRole invitee role
   * @returns an Either of team invitation or error message
   */
  async createInvitation(
    creator: AuthUser,
    teamID: string,
    inviteeEmail: string,
    inviteeRole: TeamAccessRole,
  ) {
    // validate email
    const isEmailValid = validateEmail(inviteeEmail);
    if (!isEmailValid) return E.left(INVALID_EMAIL);

    // team ID should valid
    const team = await this.teamService.getTeamWithID(teamID);
    if (!team) return E.left(TEAM_INVALID_ID);

    // invitation creator should be a TeamMember
    const isTeamMember = await this.teamService.getTeamMember(
      team.id,
      creator.uid,
    );
    if (!isTeamMember) return E.left(TEAM_MEMBER_NOT_FOUND);

    // Checking to see if the invitee is already part of the team or not
    const inviteeUser = await this.userService.findUserByEmail(inviteeEmail);
    if (O.isSome(inviteeUser)) {
      // invitee should not already a member
      const isTeamMember = await this.teamService.getTeamMember(
        team.id,
        inviteeUser.value.uid,
      );
      if (isTeamMember) return E.left(TEAM_INVITE_ALREADY_MEMBER);
    }

    // check invitee already invited earlier or not
    const teamInvitation = await this.getTeamInviteByEmailAndTeamID(
      inviteeEmail,
      team.id,
    );
    if (E.isRight(teamInvitation)) return E.left(TEAM_INVITE_MEMBER_HAS_INVITE);

    let dbInvitation: DBTeamInvitation;
    const previousInvitation = await this.getTerminalInvitationRow(
      inviteeEmail,
      team.id,
    );

    if (previousInvitation) {
      // The unique (teamID, inviteeEmail) row is reused after a terminal
      // transition so re-inviting still works while the audit trail remains.
      // The compare-and-set prevents two concurrent re-invites from both
      // winning.
      const reactivated = await this.prisma.teamInvitation.updateMany({
        where: {
          id: previousInvitation.id,
          status: {
            in: [
              TeamInvitationStatus.REVOKED,
              TeamInvitationStatus.ACCEPTED,
            ],
          },
          version: previousInvitation.version,
        },
        data: {
          creatorUid: creator.uid,
          inviteeRole,
          status: TeamInvitationStatus.ACTIVE,
          version: previousInvitation.version + 1,
          deliveryStatus: InvitationDeliveryStatus.PENDING,
          deliveryAttemptCount: 0,
          lastDeliveryError: null,
          lastDeliveryAttemptAt: null,
          deliveredAt: null,
          revokedAt: null,
          acceptedAt: null,
          acceptedByUid: null,
        },
      });

      if (reactivated.count === 0)
        return E.left(TEAM_INVITE_MEMBER_HAS_INVITE);

      dbInvitation = await this.prisma.teamInvitation.findUniqueOrThrow({
        where: { id: previousInvitation.id },
      });
    } else {
      try {
        dbInvitation = await this.prisma.teamInvitation.create({
          data: {
            teamID: team.id,
            inviteeEmail,
            inviteeRole,
            creatorUid: creator.uid,
            status: TeamInvitationStatus.ACTIVE,
            version: 0,
            deliveryStatus: InvitationDeliveryStatus.PENDING,
            deliveryAttemptCount: 0,
          },
        });
      } catch (error) {
        // The unique (teamID, inviteeEmail) constraint is the final guard for
        // concurrent creates. The existing row, including its failed delivery
        // attempts, remains available for an explicit resend.
        if (error?.code === 'P2002')
          return E.left(TEAM_INVITE_MEMBER_HAS_INVITE);
        throw error;
      }
    }

    const deliveredInvitation = await this.deliverInvitation(
      dbInvitation,
      creator,
      team.name,
    );
    const invitation = this.cast(deliveredInvitation);
    await this.pubsub.publish(
      `team/${invitation.teamID}/invite_added`,
      invitation,
    );

    return E.right(invitation);
  }

  private async getTerminalInvitationRow(
    inviteeEmail: string,
    teamID: string,
  ): Promise<DBTeamInvitation | null> {
    try {
      return await this.prisma.teamInvitation.findFirstOrThrow({
        where: {
          inviteeEmail: {
            equals: inviteeEmail,
            mode: 'insensitive',
          },
          teamID,
          status: {
            in: [TeamInvitationStatus.REVOKED, TeamInvitationStatus.ACCEPTED],
          },
        },
        orderBy: {
          createdAt: 'desc',
        },
      });
    } catch (e) {
      return null;
    }
  }

  /**
   * Re-send an existing invitation without changing its lifecycle version.
   * Delivery is a projection over the invitation, while revoke/accept are
   * lifecycle transitions. Keeping those concerns separate is what allows a
   * failed email to be retried while an active invitation remains resendable.
   */
  async resendInvitation(inviteID: string) {
    const dbInvitation = await this.getActiveInvitationRow(inviteID);
    if (!dbInvitation) return E.left(TEAM_INVITE_NO_INVITE_FOUND);

    const team = await this.teamService.getTeamWithID(dbInvitation.teamID);
    if (!team) return E.left(TEAM_INVALID_ID);

    const creator = await this.userService.findUserById(
      dbInvitation.creatorUid,
    );
    const creatorUser = O.isSome(creator)
      ? creator.value
      : ({
          uid: dbInvitation.creatorUid,
          email: '',
          displayName: null,
        } as AuthUser);

    const deliveredInvitation = await this.deliverInvitation(
      dbInvitation,
      creatorUser,
      team.name,
    );

    if (deliveredInvitation.status !== TeamInvitationStatus.ACTIVE)
      return E.left(TEAM_INVITE_NO_INVITE_FOUND);

    return E.right(this.cast(deliveredInvitation));
  }

  /**
   * Append an immutable delivery attempt and converge the invitation's delivery
   * projection only if it is still the same ACTIVE lifecycle version.
   */
  private async deliverInvitation(
    dbInvitation: DBTeamInvitation,
    creator: AuthUser,
    teamName: string,
  ): Promise<DBTeamInvitation> {
    const startedAt = new Date();
    let delivery: Awaited<
      ReturnType<MailerService['sendTeamInvitationEmail']>
    >;

    try {
      delivery = await this.mailerService.sendTeamInvitationEmail(
        dbInvitation.inviteeEmail,
        {
          template: 'team-invitation',
          variables: {
            invitee: creator.displayName ?? 'A Hoppscotch User',
            action_url: `${this.configService.get(
              'VITE_BASE_URL',
            )}/join-team?id=${dbInvitation.id}&version=${dbInvitation.version}`,
            invite_team_name: teamName,
          },
        },
      );
    } catch (error) {
      delivery = {
        ok: false,
        status: 'failed',
        error: error?.message ?? 'Failed to deliver invitation email',
        errorCode: error?.code,
      };
    }

    const succeeded = delivery?.ok !== false;
    const attemptedAt = new Date();
    const durationMs = Math.max(0, attemptedAt.getTime() - startedAt.getTime());
    const attemptStatus = succeeded
      ? InvitationDeliveryAttemptStatus.SUCCEEDED
      : InvitationDeliveryAttemptStatus.FAILED;
    const deliveryStatus = succeeded
      ? InvitationDeliveryStatus.SENT
      : InvitationDeliveryStatus.FAILED;
    const errorCode = succeeded ? null : delivery?.errorCode ?? null;
    const errorMessage = succeeded ? null : delivery?.error ?? null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        const updated = await tx.teamInvitation.updateMany({
          where: {
            id: dbInvitation.id,
            status: TeamInvitationStatus.ACTIVE,
            version: dbInvitation.version,
          },
          data: {
            deliveryStatus,
            deliveryAttemptCount: { increment: 1 },
            lastDeliveryAttemptAt: attemptedAt,
            lastDeliveryError: errorMessage,
            ...(succeeded ? { deliveredAt: attemptedAt } : {}),
          },
        });

        if (updated.count === 0) throw new InvitationStateChangedError();

        await tx.teamInvitationDeliveryAttempt.create({
          data: {
            invitationID: dbInvitation.id,
            status: attemptStatus,
            provider: 'smtp',
            attemptedAt,
            messageId: succeeded ? delivery?.messageId ?? null : null,
            errorCode,
            errorMessage,
            durationMs,
          },
        });

        return tx.teamInvitation.findUniqueOrThrow({
          where: {
            id: dbInvitation.id,
          },
        });
      });
    } catch (error) {
      if (error instanceof InvitationStateChangedError) {
        return this.prisma.teamInvitation.findUniqueOrThrow({
          where: {
            id: dbInvitation.id,
          },
        });
      }
      throw error;
    }
  }

  /**
   * Fetch retained delivery attempts for an invitation record page.
   */
  async getDeliveryAttempts(
    inviteID: string,
  ): Promise<TeamInvitationDeliveryAttempt[]> {
    const attempts = await this.prisma.teamInvitationDeliveryAttempt.findMany({
      where: {
        invitationID: inviteID,
      },
      orderBy: {
        attemptedAt: 'asc',
      },
    });

    return attempts.map((attempt) => this.castDeliveryAttempt(attempt));
  }

  /**
   * Revoke a team invitation
   * @param inviteID invite id
   * @param expectedVersion lifecycle version observed by the caller
   * @returns an Either of true or error message
   */
  async revokeInvitation(inviteID: string, expectedVersion?: number) {
    // check if the invite exists
    const invitation = await this.getActiveInvitationRow(inviteID);
    if (!invitation) return E.left(TEAM_INVITE_NO_INVITE_FOUND);

    const version =
      expectedVersion === undefined ? invitation.version : expectedVersion;
    if (version !== invitation.version) return E.left(TEAM_INVITE_STATE_CHANGED);

    // Compare-and-set: only the request that still sees the same ACTIVE
    // version may move the record to REVOKED. An in-flight accept holding a
    // stale version loses here (and vice versa).
    const updated = await this.prisma.teamInvitation.updateMany({
      where: {
        id: inviteID,
        status: TeamInvitationStatus.ACTIVE,
        version,
      },
      data: {
        status: TeamInvitationStatus.REVOKED,
        version: version + 1,
        revokedAt: new Date(),
      },
    });

    if (updated.count === 0) return E.left(TEAM_INVITE_STATE_CHANGED);

    await this.pubsub.publish(
      `team/${invitation.teamID}/invite_removed`,
      invitation.id,
    );

    return E.right(true);
  }

  /**
   * Accept a team invitation
   * @param inviteID invite id
   * @param acceptedBy user who accepted the invitation
   * @param expectedVersion lifecycle version observed by the caller
   * @returns an Either of team member or error message
   */
  async acceptInvitation(
    inviteID: string,
    acceptedBy: AuthUser,
    expectedVersion?: number,
  ) {
    // check if the invite exists
    const invitation = await this.getActiveInvitationRow(inviteID);
    if (!invitation) return E.left(TEAM_INVITE_NO_INVITE_FOUND);

    // make sure the user is not already a member of the team
    const teamMemberInvitee = await this.teamService.getTeamMember(
      invitation.teamID,
      acceptedBy.uid,
    );
    if (teamMemberInvitee) return E.left(TEAM_INVITE_ALREADY_MEMBER);

    // make sure the user is the same as the invitee
    if (
      acceptedBy.email.toLowerCase() !==
      invitation.inviteeEmail.toLowerCase()
    )
      return E.left(TEAM_INVITE_EMAIL_DO_NOT_MATCH);

    const version =
      expectedVersion === undefined ? invitation.version : expectedVersion;
    if (version !== invitation.version)
      return E.left(TEAM_INVITE_NO_INVITE_FOUND);

    try {
      // The membership insert and the ACTIVE -> ACCEPTED compare-and-set
      // happen in one transaction. A revoke that won the version race
      // therefore leaves no member behind.
      const teamMember = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.teamInvitation.updateMany({
          where: {
            id: inviteID,
            status: TeamInvitationStatus.ACTIVE,
            version,
          },
          data: {
            status: TeamInvitationStatus.ACCEPTED,
            version: version + 1,
            acceptedAt: new Date(),
            acceptedByUid: acceptedBy.uid,
          },
        });

        if (updated.count === 0) throw new InvitationStateChangedError();

        const dbMember = await tx.teamMember.create({
          data: {
            teamID: invitation.teamID,
            userUid: acceptedBy.uid,
            role: invitation.inviteeRole,
          },
        });

        return <TeamMember>{
          membershipID: dbMember.id,
          userUid: dbMember.userUid,
          role: TeamAccessRole[dbMember.role],
        };
      });

      await this.pubsub.publish(
        `team/${invitation.teamID}/member_added`,
        teamMember,
      );
      await this.pubsub.publish(
        `team/${invitation.teamID}/invite_removed`,
        inviteID,
      );

      return E.right(teamMember);
    } catch (e) {
      if (e instanceof InvitationStateChangedError) {
        return E.left(TEAM_INVITE_NO_INVITE_FOUND);
      }
      if (e?.code === 'P2002') return E.left(TEAM_INVITE_ALREADY_MEMBER);
      throw e;
    }
  }

  /**
   * Fetch all team invitations for a given team.
   * @param teamID team id
   * @returns array of team invitations for a team
   */
  async getTeamInvitations(teamID: string) {
    const dbInvitations = await this.prisma.teamInvitation.findMany({
      where: {
        teamID: teamID,
        status: TeamInvitationStatus.ACTIVE,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    const invitations: TeamInvitation[] = dbInvitations.map((dbInvitation) =>
      this.cast(dbInvitation),
    );

    return invitations;
  }
}
