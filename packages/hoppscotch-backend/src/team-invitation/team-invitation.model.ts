import { Field, ID, Int, ObjectType, registerEnumType } from '@nestjs/graphql';
import { TeamAccessRole } from '../team/team.model';

export enum TeamInvitationStatus {
  ACTIVE = 'ACTIVE',
  REVOKED = 'REVOKED',
  ACCEPTED = 'ACCEPTED',
}

registerEnumType(TeamInvitationStatus, {
  name: 'TeamInvitationStatus',
  description: 'Lifecycle state of a team invitation',
});

export enum InvitationDeliveryStatus {
  PENDING = 'PENDING',
  SENT = 'SENT',
  FAILED = 'FAILED',
}

registerEnumType(InvitationDeliveryStatus, {
  name: 'InvitationDeliveryStatus',
  description: 'Result of the most recent delivery attempt',
});

export enum InvitationDeliveryAttemptStatus {
  SUCCEEDED = 'SUCCEEDED',
  FAILED = 'FAILED',
}

registerEnumType(InvitationDeliveryAttemptStatus, {
  name: 'InvitationDeliveryAttemptStatus',
});

@ObjectType()
export class TeamInvitation {
  @Field(() => ID, {
    description: 'ID of the invite',
  })
  id: string;

  @Field(() => ID, {
    description: 'ID of the team the invite is to',
  })
  teamID: string;

  @Field(() => ID, {
    description: 'UID of the creator of the invite',
  })
  creatorUid: string;

  @Field({
    description: 'Email of the invitee',
  })
  inviteeEmail: string;

  @Field(() => TeamAccessRole, {
    description: 'The role that will be given to the invitee',
  })
  inviteeRole: TeamAccessRole;

  @Field(() => TeamInvitationStatus, {
    description: 'Current lifecycle state of the invitation',
  })
  status: TeamInvitationStatus;

  @Field(() => Int, {
    description:
      'Monotonic lifecycle version. Mutations must compare this value before changing state.',
  })
  version: number;

  @Field(() => InvitationDeliveryStatus, {
    description: 'Delivery state of the invitation email',
  })
  deliveryStatus: InvitationDeliveryStatus;

  @Field(() => Int, {
    description: 'Number of delivery attempts made for this invitation',
  })
  deliveryAttemptCount: number;

  @Field(() => Date, {
    description: 'When the invitation was created',
  })
  createdAt: Date;

  @Field(() => Date, {
    description: 'When the invitation was last changed',
  })
  updatedAt: Date;

  @Field(() => Date, {
    nullable: true,
    description: 'When the invitation email was last delivered successfully',
  })
  deliveredAt: Date | null;

  @Field(() => Date, {
    nullable: true,
    description: 'When the most recent delivery attempt was made',
  })
  lastDeliveryAttemptAt: Date | null;

  @Field(() => String, {
    nullable: true,
    description: 'Error returned by the most recent failed delivery attempt',
  })
  lastDeliveryError: string | null;

  @Field(() => Date, {
    nullable: true,
    description: 'When the invitation was revoked',
  })
  revokedAt: Date | null;

  @Field(() => Date, {
    nullable: true,
    description: 'When the invitation was accepted',
  })
  acceptedAt: Date | null;

  @Field(() => ID, {
    nullable: true,
    description: 'UID of the user who accepted the invitation',
  })
  acceptedByUid: string | null;
}

@ObjectType()
export class TeamInvitationDeliveryAttempt {
  @Field(() => ID)
  id: string;

  @Field(() => ID)
  invitationID: string;

  @Field(() => InvitationDeliveryAttemptStatus)
  status: InvitationDeliveryAttemptStatus;

  @Field(() => String)
  provider: string;

  @Field(() => Date)
  attemptedAt: Date;

  @Field(() => String, { nullable: true })
  messageId: string | null;

  @Field(() => String, { nullable: true })
  errorCode: string | null;

  @Field(() => String, { nullable: true })
  errorMessage: string | null;

  @Field(() => Int)
  durationMs: number;
}
