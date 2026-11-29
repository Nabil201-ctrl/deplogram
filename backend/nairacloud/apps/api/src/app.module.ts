import { Module } from '@nestjs/common';
import { PrometheusModule } from '@willsoto/nestjs-prometheus';
import { LoggerModule, Logger } from 'nestjs-pino';
import { CoreModule } from '@nairacloud/domain';
import { ScrubbedLoggerService, createScrubbedLoggerProvider } from '@nairacloud/common';

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL ?? 'info',
        transport:
          process.env.NODE_ENV === 'production'
            ? undefined
            : { target: 'pino-pretty', options: { singleLine: true, colorize: true } },
        autoLogging: true,
        redact: ['req.headers.authorization', 'req.headers.cookie'],
      },
    }),
    PrometheusModule.register({
      path: '/metrics',
      defaultMetrics: { enabled: true },
    }),
    CoreModule,
  ],
  providers: [
    createScrubbedLoggerProvider(Logger),
    {
      provide: 'APP_LOGGER',
      useExisting: 'SCRUBBED_LOGGER',
    },
  ],
})
export class AppModule {}
