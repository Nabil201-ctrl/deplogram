import { ApiProperty } from '@nestjs/swagger';
import { PLANS, type Plan } from '../types.js';

export class WorkspaceDto {
  @ApiProperty({ example: 'ws_personal' })
  id: string;

  @ApiProperty({ example: 'Personal Galley' })
  name: string;

  @ApiProperty({ example: 'personal' })
  kind: 'personal' | 'team';

  @ApiProperty({ example: 'free', enum: [...PLANS, 'plus', 'enterprise'] })
  plan: Plan | 'plus' | 'enterprise';
}
