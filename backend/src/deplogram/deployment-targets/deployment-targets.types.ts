export type DeploymentTargetProvider = 'ssh' | 'nairacloud';

export type ProviderConnectionState =
  | 'ready'
  | 'unconfigured'
  | 'unreachable'
  | 'not_implemented';

export interface DeploymentProviderStatus {
  provider: DeploymentTargetProvider;
  label: string;
  state: ProviderConnectionState;
  enabled: boolean;
  capabilities: {
    deploy: boolean;
    provision: boolean;
  };
  message: string;
}

export interface DeploymentProvidersResponse {
  providers: DeploymentProviderStatus[];
  checkedAt: string;
}
