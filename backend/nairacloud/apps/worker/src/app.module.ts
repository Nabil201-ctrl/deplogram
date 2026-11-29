import { Module, LoggerService } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv, ScrubbedLoggerService } from '@nairacloud/common';
import { MongooseModule } from '@nairacloud/mongoose';
import { ProviderAdapterModule } from '@nairacloud/provider-adapter';
import {
  MailModule,
  NotificationsModule,
  ProcessorsModule,
  QueueModule,
  RedisModule,
  RealtimeModule,
  RepeatableJobsBootstrap,
} from '@nairacloud/domain';

/** Prints to stdout/stderr directly. Do NOT wrap a Nest Logger here — Nest's
 *  static Logger routes through the active instance logger (the scrubbed one),
 *  which caused a log() <-> DefaultLogger.log() infinite recursion. */
class DefaultLogger implements LoggerService {
  log(message: any, ...optionalParams: any[]) {
    console.log(message, ...optionalParams);
  }
  error(message: any, trace?: string, ...optionalParams: any[]) {
    console.error(message, trace, ...optionalParams);
  }
  warn(message: any, ...optionalParams: any[]) {
    console.warn(message, ...optionalParams);
  }
  debug(message: any, ...optionalParams: any[]) {
    console.debug(message, ...optionalParams);
  }
  verbose(message: any, ...optionalParams: any[]) {
    console.log(message, ...optionalParams);
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
      envFilePath: ['.env', '../../.env'],
    }),
    MongooseModule,
    RedisModule,
    MailModule,
    QueueModule,
    RealtimeModule,
    ProviderAdapterModule,
    NotificationsModule,
    ProcessorsModule,
  ],
  providers: [
    RepeatableJobsBootstrap,
    {
      provide: 'SCRUBBED_LOGGER',
      useFactory: () => new ScrubbedLoggerService(new DefaultLogger()),
    },
    {
      provide: 'APP_LOGGER',
      useExisting: 'SCRUBBED_LOGGER',
    },
  ],
})
export class WorkerModule {}
