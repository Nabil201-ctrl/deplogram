import { IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Matches } from 'class-validator';

export class OnboardNodeDto {
  @Matches(/^[A-Za-z0-9._-]{2,64}$/, { message: 'name must be 2-64 chars of letters/numbers/._-' })
  name!: string;

  @IsString()
  provider!: string;

  @IsString()
  region!: string;

  /**
   * Compute runtime for this node. Default docker.
   * "incus" enables the secure controlled stack (Ubuntu 22.04/24.04 LTS host,
   * ZFS/dir storage, UFW+Fail2Ban, unattended-upgrades) beside Falco/watchdog.
   */
  @IsOptional()
  @IsIn(['docker', 'incus'])
  runtime?: 'docker' | 'incus';

  /** Public IPv4/IPv6 or hostname the control plane can SSH into. */
  @Matches(/^[A-Za-z0-9_.:\-\[\]]+$/, { message: 'ip must be an IP address or hostname' })
  ip!: string;

  @IsOptional()
  @IsString()
  sshUser?: string;

  @IsOptional()
  @IsInt()
  sshPort?: number;

  @IsOptional()
  @IsString()
  sshPassword?: string;

  /** OpenSSH/PEM private key for key-based node auth. */
  @IsOptional()
  @IsString()
  sshPrivateKey?: string;

  /** Matching OpenSSH public key line (required with sshPrivateKey). */
  @IsOptional()
  @IsString()
  sshPublicKey?: string;

  /** Passphrase for an encrypted private key. */
  @IsOptional()
  @IsString()
  sshPrivateKeyPassphrase?: string;

  @IsOptional()
  @IsNumber()
  cpu?: number;

  @IsOptional()
  @IsInt()
  ramMb?: number;

  @IsOptional()
  @IsInt()
  storageGb?: number;

  @IsOptional()
  @IsNumber()
  reservedCpu?: number;

  @IsOptional()
  @IsInt()
  reservedRamMb?: number;

  @IsOptional()
  @IsInt()
  reservedStorageGb?: number;
  @IsOptional()
  @IsBoolean()
  buildImages?: boolean;

  @IsOptional()
  sellPlan?: unknown;

  /**
   * Administrative purpose label for the node.
   * "public" — general pool (default). "partner"/"private"/"dedicated" make
   * the node private so only allowlisted users can be scheduled onto it.
   */
  @IsOptional()
  @IsIn(['public', 'partner', 'private', 'dedicated'])
  purpose?: 'public' | 'partner' | 'private' | 'dedicated';

  /**
   * When true, this node is a Docker/DinD pool (only docker/full clusters).
   * When false, no-Docker pool (only minimal clusters). Docker and no-Docker
   * never share a node. Incus nodes are always forced to false.
   */
  @IsOptional()
  @IsBoolean()
  allowsContainerization?: boolean;

  /** Probe transcript (cmd/out/code) captured before onboarding, persisted
   *  on the node so the admin can audit exactly what ran. */
  @IsOptional()
  commandLog?: unknown;
}
