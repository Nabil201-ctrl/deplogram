import { Injectable, LoggerService, Scope } from '@nestjs/common';
import { SecretsScrubber } from './secrets-scrubber';

@Injectable({ scope: Scope.TRANSIENT })
export class ScrubbedLoggerService implements LoggerService {
  private readonly scrubber = new SecretsScrubber();

  constructor(private readonly inner: LoggerService) {}

  log(message: any, ...optionalParams: any[]): void {
    const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
    this.inner.log(scrubbedMessage, ...scrubbedParams);
  }

  error(message: any, trace?: string, ...optionalParams: any[]): void {
    const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
    this.inner.error(scrubbedMessage, trace, ...scrubbedParams);
  }

  warn(message: any, ...optionalParams: any[]): void {
    const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
    this.inner.warn(scrubbedMessage, ...scrubbedParams);
  }

  debug(message: any, ...optionalParams: any[]): void {
    if (this.inner.debug) {
      const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
      this.inner.debug(scrubbedMessage, ...scrubbedParams);
    }
  }

  verbose(message: any, ...optionalParams: any[]): void {
    if (this.inner.verbose) {
      const [scrubbedMessage, ...scrubbedParams] = this.scrubArgs(message, optionalParams);
      this.inner.verbose(scrubbedMessage, ...scrubbedParams);
    }
  }

  private scrubArgs(message: any, optionalParams: any[]): any[] {
    const scrubbedMessage = this.scrubber.scrubObject(message);
    const scrubbedParams = optionalParams.map((p) => this.scrubber.scrubObject(p));
    return [scrubbedMessage, ...scrubbedParams];
  }
}

export function createScrubbedLoggerProvider(innerLoggerToken: any) {
  return {
    provide: 'SCRUBBED_LOGGER',
    useFactory: (inner: LoggerService) => new ScrubbedLoggerService(inner),
    inject: [innerLoggerToken],
  };
}
