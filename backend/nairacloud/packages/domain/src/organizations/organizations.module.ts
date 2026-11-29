import { Module } from '@nestjs/common';

/**
 * MVP: one user = one org, created at signup. Module is a placeholder so
 * the control plane can grow team invites without a rewrite.
 */
@Module({})
export class OrganizationsModule {}
