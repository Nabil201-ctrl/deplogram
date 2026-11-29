import { Module } from '@nestjs/common';
import { SupportMacroController } from './macros.controller';
import { SupportMacroService } from './macros.service';

@Module({
  controllers: [SupportMacroController],
  providers: [SupportMacroService],
  exports: [SupportMacroService],
})
export class SupportMacrosModule {}
