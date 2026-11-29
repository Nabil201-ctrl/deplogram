import { aes256GcmDecrypt } from '@nairacloud/common';

export type NodeSshRecord = {
  ip?: string | null;
  sshUser?: string | null;
  sshPort?: number | null;
  sshPasswordEnc?: string | null;
  sshKeyPrivateEnc?: string | null;
  sshKeyPassphraseEnc?: string | null;
  sshKeyPublic?: string | null;
  sshKnownHosts?: string | null;
};

export type ResolvedNodeSsh = {
  host: string;
  user: string;
  port: number;
  password?: string;
  privateKey?: string;
  passphrase?: string;
  knownHosts?: string | null;
};

/** Decrypt node SSH credentials for worker/control-plane outbound SSH. */
export function resolveNodeSshCreds(node: NodeSshRecord, encKey: string): ResolvedNodeSsh {
  if (!node.ip) throw new Error('node ip missing');
  if (!encKey) throw new Error('ONBOARD_ENC_KEY missing');
  const password = node.sshPasswordEnc
    ? aes256GcmDecrypt(String(node.sshPasswordEnc), encKey)
    : undefined;
  const privateKey = node.sshKeyPrivateEnc
    ? aes256GcmDecrypt(String(node.sshKeyPrivateEnc), encKey)
    : undefined;
  const passphrase = node.sshKeyPassphraseEnc
    ? aes256GcmDecrypt(String(node.sshKeyPassphraseEnc), encKey)
    : undefined;
  if (!password && !privateKey) throw new Error('node ssh credentials missing');
  return {
    host: node.ip,
    user: node.sshUser || 'root',
    port: node.sshPort || 22,
    password,
    privateKey,
    passphrase,
    knownHosts: node.sshKnownHosts ?? null,
  };
}
