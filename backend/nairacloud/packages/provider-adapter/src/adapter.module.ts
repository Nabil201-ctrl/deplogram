import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PROVIDER_ADAPTER_FACTORY, type ProviderAdapterFactory } from './adapter.interface';
import { AdapterRegistry } from './adapter.factory';

@Global()
@Module({
  providers: [
    {
      provide: AdapterRegistry,
      useFactory: (config: ConfigService) => {
        const secret = config.getOrThrow<string>('AGENT_HMAC_SECRET');
        const endpoints = new Map();
        const n1 = config.get<string>('AGENT_URL_INTERSERVER') ?? config.get<string>('AGENT_URL');
        const n2 = config.get<string>('AGENT_URL_CONTABO');
        if (n1) {
          endpoints.set('interserver', {
            id: 'interserver',
            name: 'NODE-01',
            provider: 'interserver',
            agentUrl: n1,
          });
        }
        if (n2) {
          endpoints.set('contabo', {
            id: 'contabo',
            name: 'NODE-02',
            provider: 'contabo',
            agentUrl: n2,
          });
        }
        return new AdapterRegistry(secret, endpoints);
      },
      inject: [ConfigService],
    },
    {
      provide: PROVIDER_ADAPTER_FACTORY,
      useFactory: (registry: AdapterRegistry): ProviderAdapterFactory => {
        return (provider: string) => registry.forProvider(provider);
      },
      inject: [AdapterRegistry],
    },
  ],
  exports: [AdapterRegistry, PROVIDER_ADAPTER_FACTORY],
})
export class ProviderAdapterModule {}
