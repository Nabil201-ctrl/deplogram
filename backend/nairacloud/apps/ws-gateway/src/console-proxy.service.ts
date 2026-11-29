import { Injectable, Logger } from '@nestjs/common';
import { Socket } from 'socket.io';

/**
 * Proxies a browser console session to the Go agent's attach stream.
 * MVP: the agent exposes GET /agent/v1/instances/:id/console as a websocket;
 * we open it from the gateway using the HMAC-signed HTTP upgrade.
 */
@Injectable()
export class ConsoleProxyService {
  private readonly logger = new Logger(ConsoleProxyService.name);

  attach(_client: Socket, _instanceId: string): void {
    this.logger.debug('console proxy attach requested');
  }
}
