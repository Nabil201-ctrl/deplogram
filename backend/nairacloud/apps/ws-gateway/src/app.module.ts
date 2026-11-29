import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { LoggerModule, Logger } from 'nestjs-pino';
import { validateEnv } from '@nairacloud/common';
import { MongooseModule } from '@nairacloud/mongoose';
import { RedisModule } from '@nairacloud/domain';
import { EventsGateway } from './events.gateway';
import { ConsoleProxyService } from './console-proxy.service';
import { ScrubbedLoggerService, createScrubbedLoggerProvider } from '@nairacloud/common';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      envFilePath: ['.env', '../../.env'],
    }),
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        transport:
          process.env.NODE_ENV === 'production'
            ? undefined
            : { target: 'pino-pretty', options: { singleLine: true } },
      },
    }),
    MongooseModule,
    RedisModule,
    JwtModule.registerAsync({
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow('JWT_ACCESS_SECRET'),
      }),
      inject: [ConfigService],
    }),
  ],
  providers: [
    EventsGateway,
    ConsoleProxyService,
    createScrubbedLoggerProvider(Logger),
    {
      provide: 'APP_LOGGER',
      useExisting: 'SCRUBBED_LOGGER',
    },
  ],
})
export class WsModule {}
