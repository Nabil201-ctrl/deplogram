import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import Redis from 'ioredis';
import { REDIS_KEYS, WS_EVENTS, corsOrigins, sha256, type JwtPayload } from '@nairacloud/common';
import { RefreshTokenModel, UserModel, UserStatus } from '@nairacloud/mongoose';
import { REDIS, REDIS_SUB } from '@nairacloud/domain';
import { Inject } from '@nestjs/common';
import { WS_CHANNEL, type RealtimeMessage } from '@nairacloud/domain';

@WebSocketGateway({
  namespace: '/ws',
  cors: { origin: true, credentials: true },
})
export class EventsGateway implements OnGatewayInit, OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  private readonly logger = new Logger(EventsGateway.name);

  constructor(
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(REDIS_SUB) private readonly sub: Redis,
  ) {}

  afterInit(server: Server) {
    const origins = corsOrigins(this.config.get('CORS_ORIGINS', ''));
    const engine = (server as any).engine;
    if (engine?.opts) {
      engine.opts.cors = { origin: origins.length ? origins : true, credentials: true };
    }
    void this.sub.subscribe(WS_CHANNEL);
    this.sub.on('message', (channel, raw) => {
      if (channel !== WS_CHANNEL) return;
      try {
        const msg = JSON.parse(raw) as RealtimeMessage;
        if (msg.room) this.server.to(msg.room).emit(msg.event, msg.data);
        else this.server.emit(msg.event, msg.data);
      } catch (err) {
        this.logger.warn(`bad realtime payload: ${err}`);
      }
    });
    this.logger.log('WS gateway subscribed to Redis nc:ws');
  }

  async handleConnection(client: Socket) {
    try {
      const user = await this.authenticate(client);
      client.data.user = user;
      await client.join(`user:${user.sub}`);
      if (user.role === 'ADMIN' || user.role === 'SUPPORT') {
        await client.join('admin');
      }
      client.emit('ready', { userId: user.sub, role: user.role });
    } catch {
      client.emit('error', { code: 'UNAUTHORIZED', message: 'Invalid socket auth' });
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket) {
    this.logger.debug(`disconnect ${client.id}`);
  }

  @SubscribeMessage(WS_EVENTS.CONSOLE_SUBSCRIBE)
  async consoleSubscribe(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { instanceId: string; token: string },
  ) {
    const raw = await this.redis.get(REDIS_KEYS.consoleToken(body.token));
    if (!raw) {
      client.emit('error', { code: 'CONSOLE_TOKEN_INVALID', message: 'Console token expired' });
      return;
    }
    const parsed = JSON.parse(raw) as { instanceId: string; userId: string };
    const user = client.data.user as JwtPayload;
    if (parsed.instanceId !== body.instanceId || parsed.userId !== user.sub) {
      if (user.role !== 'ADMIN') {
        client.emit('error', { code: 'FORBIDDEN', message: 'Not allowed' });
        return;
      }
    }
    await client.join(`console:${body.instanceId}`);
    client.emit(WS_EVENTS.INSTANCE_PROVISIONING_PROGRESS, {
      instanceId: body.instanceId,
      step: 'console-attached',
    });
  }

  @SubscribeMessage(WS_EVENTS.CONSOLE_INPUT)
  consoleInput(
    @ConnectedSocket() client: Socket,
    @MessageBody() body: { instanceId: string; data: string },
  ) {
    this.server.to(`console:${body.instanceId}`).emit(WS_EVENTS.CONSOLE_DATA, {
      instanceId: body.instanceId,
      data: body.data,
    });
  }

  /**
   * Application-level heartbeat. The SPA emits `ping` every 30s and forcibly
   * closes + reconnects the socket if no `pong` arrives within 10s, so an
   * unanswered ping tears the realtime socket down every ~40 seconds. This
   * must always reply.
   */
  @SubscribeMessage(WS_EVENTS.PING)
  ping(@ConnectedSocket() client: Socket) {
    client.emit(WS_EVENTS.PONG, { t: Date.now() });
  }

  private async authenticate(client: Socket): Promise<JwtPayload> {
    const fromAuth = client.handshake.auth?.token as string | undefined;
    const header = client.handshake.headers.authorization;
    const cookieHeader = client.handshake.headers.cookie ?? '';
    const cookieOf = (name: string): string | undefined =>
      cookieHeader
        .split(';')
        .map((p) => p.trim())
        .find((p) => p.startsWith(`${name}=`))
        ?.split('=')[1];
    const accessName = this.config.get('COOKIE_ACCESS', 'nc_access');
    const refreshName = this.config.get('COOKIE_REFRESH', 'nc_refresh');
    const fromCookie = cookieOf(accessName);

    const token =
      fromAuth ?? (header?.startsWith('Bearer ') ? header.slice(7) : undefined) ?? fromCookie;
    if (token) {
      try {
        return await this.jwt.verifyAsync<JwtPayload>(token, {
          secret: this.config.getOrThrow('JWT_ACCESS_SECRET'),
        });
      } catch {
        // Expired/invalid access token — fall through to the refresh cookie.
      }
    }

    // Long-lived sockets must survive access-token expiry: Socket.IO reconnects
    // at arbitrary times, and the SPA cannot read the httpOnly access cookie to
    // send a freshly rotated token. Accept a valid, unrevoked refresh token
    // instead — it grants no capability the holder did not already have (they
    // could call POST /v1/auth/refresh for an access token) and revocation is
    // still enforced from the RefreshToken row.
    const refresh = cookieOf(refreshName);
    if (!refresh) throw new Error('no token');
    const payload = await this.jwt.verifyAsync<JwtPayload>(refresh, {
      secret: this.config.getOrThrow('JWT_REFRESH_SECRET'),
    });
    if (payload.typ !== 'refresh') throw new Error('invalid token type');
    const stored = await RefreshTokenModel.findOne({ hashedToken: sha256(refresh) });
    if (!stored || stored.revokedAt || stored.expiresAt < new Date()) {
      throw new Error('refresh token revoked');
    }
    const user = await UserModel.findOne({ _id: payload.sub });
    if (!user || user.status !== UserStatus.ACTIVE) throw new Error('account inactive');
    return payload;
  }
}
