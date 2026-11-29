import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiParam, ApiQuery } from '@nestjs/swagger';
import { Public } from '@nairacloud/common';
import { LegalService } from './legal.service';

@ApiTags('Legal')
@Controller('legal')
export class LegalController {
  constructor(private readonly legalService: LegalService) {}

  @Public()
  @Get('terms')
  @ApiOperation({ summary: 'Get Terms of Use' })
  @ApiQuery({ name: 'version', required: false, description: 'Document version (default: latest)' })
  async getTerms(@Query('version') version?: string) {
    return this.legalService.getDocument('terms', version);
  }

  @Public()
  @Get('privacy')
  @ApiOperation({ summary: 'Get Privacy Policy' })
  @ApiQuery({ name: 'version', required: false, description: 'Document version (default: latest)' })
  async getPrivacy(@Query('version') version?: string) {
    return this.legalService.getDocument('privacy', version);
  }

  @Public()
  @Get('cookies')
  @ApiOperation({ summary: 'Get Cookie Policy' })
  @ApiQuery({ name: 'version', required: false, description: 'Document version (default: latest)' })
  async getCookies(@Query('version') version?: string) {
    return this.legalService.getDocument('cookies', version);
  }

  @Public()
  @Get('acceptable-use')
  @ApiOperation({ summary: 'Get Acceptable Use Policy' })
  @ApiQuery({ name: 'version', required: false, description: 'Document version (default: latest)' })
  async getAcceptableUse(@Query('version') version?: string) {
    return this.legalService.getDocument('acceptable-use', version);
  }

  @Public()
  @Get('dpa')
  @ApiOperation({ summary: 'Get Data Processing Agreement' })
  @ApiQuery({ name: 'version', required: false, description: 'Document version (default: latest)' })
  async getDPA(@Query('version') version?: string) {
    return this.legalService.getDocument('dpa', version);
  }

  @Public()
  @Get(':docType')
  @ApiOperation({ summary: 'Get legal document by type' })
  @ApiParam({ name: 'docType', enum: ['terms', 'privacy', 'cookies', 'acceptable-use', 'dpa'] })
  @ApiQuery({ name: 'version', required: false })
  async getDocument(@Param('docType') docType: string, @Query('version') version?: string) {
    return this.legalService.getDocument(docType, version);
  }
}
