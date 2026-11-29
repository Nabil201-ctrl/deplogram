/**
 * Networking model for the instance platform — routed networking.
 *
 * Each instance has its own network identity. A public IPv4 is **routed** to
 * the instance (not port-mapped to a random host port): the instance listens
 * on its own IP:22, the node routes the public address to the instance's
 * private IP, and a per-instance firewall gates the traffic.
 */

/** A routable IPv4 address in the public pool. */
export type IPv4 = string;

/** Whether the instance's traffic is shared or gets its own routed address. */
export type NetworkMode = 'shared' | 'routed';

export type FirewallAction = 'accept' | 'drop';
export type FirewallProto = 'tcp' | 'udp' | 'icmp' | 'all';

/** One rule of a per-instance firewall policy. */
export interface FirewallRule {
  action: FirewallAction;
  direction: 'inbound' | 'outbound';
  proto: FirewallProto;
  /** TCP/UDP port (omitted for icmp/all). */
  port?: number;
  /** Source (inbound) or destination (outbound) CIDR. */
  cidr?: string;
  description?: string;
}

/**
 * Default firewall: allow SSH inbound from anywhere, accept already-established
 * return traffic, then default-deny inbound. (A production profile would scope
 * SSH by CIDR or require key-restricted console.)
 */
export function defaultFirewall(): FirewallRule[] {
  return [
    { action: 'accept', direction: 'inbound', proto: 'tcp', port: 22, description: 'SSH' },
    { action: 'accept', direction: 'inbound', proto: 'all', description: 'related/established' },
    { action: 'drop', direction: 'inbound', proto: 'all', description: 'default deny' },
  ];
}

/**
 * The instance's first-class network identity.
 *
 *  - `networkId` separates the **management network** (platform → node,
 *    customers cannot reach it) from the **data network** (customer → instance).
 *  - `privateIp` is used internally by the platform to route to the instance.
 *  - `publicIp` (routed) is what the customer sees and connects to.
 */
export interface InstanceNetwork {
  /** Platform internal network segment (per-node pod/CIDR). */
  networkId: string;
  /** Private IP on the node's data network (e.g. 10.20.0.2). */
  privateIp: string;
  /** Routed public IPv4, allocated from the pool (undefined for shared plans). */
  publicIp?: IPv4;
  /** Firewall policy applied to this instance. */
  firewall: FirewallRule[];
}
