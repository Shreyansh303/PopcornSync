// Finds the selected ICE candidate pair in a getStats() report and classifies it. Addresses are only
// read to tell IPv4 from IPv6; they are never copied into the result, so they never reach the log.

export type StatsLike = { id: string; type: string } & Record<string, unknown>;

export type CandidateType = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
export type Protocol = 'udp' | 'tcp' | 'unknown';
export type IpFamily = 'IPv4' | 'IPv6' | 'mDNS' | 'unknown';

export interface CandidateInfo {
  type: CandidateType;
  protocol: Protocol;
  family: IpFamily;
  /** For relay candidates: how this side reaches the TURN server (udp, tcp, tls). */
  relayProtocol: string | null;
}

export interface PairInfo {
  id: string;
  local: CandidateInfo;
  remote: CandidateInfo;
  /** IP family of the path, from whichever side reports a usable address. */
  family: IpFamily;
  relayed: boolean;
  /** ICE-level round trip time (STUN consent checks), if the browser reports it. */
  currentRttMs: number | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

export function ipFamily(address: string | null): IpFamily {
  if (!address) return 'unknown';
  const a = address.replace(/^\[|\]$/g, '').toLowerCase();
  if (a.endsWith('.local')) return 'mDNS';
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(a)) return 'IPv4';
  if (a.includes(':')) return 'IPv6';
  return 'unknown';
}

function candidateInfo(c: StatsLike | undefined): CandidateInfo {
  if (!c) return { type: 'unknown', protocol: 'unknown', family: 'unknown', relayProtocol: null };
  const t = str(c.candidateType);
  const p = str(c.protocol)?.toLowerCase() ?? null;
  return {
    type: t === 'host' || t === 'srflx' || t === 'prflx' || t === 'relay' ? t : 'unknown',
    protocol: p === 'udp' || p === 'tcp' ? p : 'unknown',
    family: ipFamily(str(c.address) ?? str(c.ip)),
    relayProtocol: str(c.relayProtocol),
  };
}

function pickPair(byId: Map<string, StatsLike>): StatsLike | null {
  // Spec way (Chrome): the transport names its selected pair.
  for (const s of byId.values()) {
    if (s.type !== 'transport') continue;
    const pairId = str(s.selectedCandidatePairId);
    const pair = pairId ? byId.get(pairId) : undefined;
    if (pair && pair.type === 'candidate-pair') return pair;
  }
  // Fallbacks: a pair flagged selected (older Firefox), then a nominated, succeeded pair.
  for (const s of byId.values()) if (s.type === 'candidate-pair' && s.selected === true) return s;
  for (const s of byId.values()) if (s.type === 'candidate-pair' && s.nominated === true && s.state === 'succeeded') return s;
  return null;
}

export function selectedPair(stats: Iterable<StatsLike>): PairInfo | null {
  const byId = new Map<string, StatsLike>();
  for (const s of stats) byId.set(s.id, s);
  const pair = pickPair(byId);
  if (!pair) return null;
  const local = candidateInfo(byId.get(str(pair.localCandidateId) ?? ''));
  const remote = candidateInfo(byId.get(str(pair.remoteCandidateId) ?? ''));
  const known = (f: IpFamily) => f === 'IPv4' || f === 'IPv6';
  const family = known(local.family)
    ? local.family
    : known(remote.family)
      ? remote.family
      : local.family === 'mDNS' || remote.family === 'mDNS'
        ? 'mDNS'
        : 'unknown';
  const rtt = typeof pair.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 10000) / 10 : null;
  return {
    id: pair.id,
    local,
    remote,
    family,
    relayed: local.type === 'relay' || remote.type === 'relay',
    currentRttMs: rtt,
  };
}

const side = (c: CandidateInfo) => `${c.type}/${c.protocol}${c.relayProtocol ? ` (relay via ${c.relayProtocol})` : ''}`;

/** e.g. "srflx/udp -> prflx/udp, IPv4". */
export function describePair(p: PairInfo): string {
  return `${side(p.local)} -> ${side(p.remote)}, ${p.family}`;
}

export function connectionWords(p: PairInfo | null): string {
  if (!p) return 'unknown';
  return p.relayed ? 'relayed (through a TURN server)' : 'direct (peer to peer)';
}
