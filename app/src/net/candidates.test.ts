import { describe, expect, it } from 'vitest';
import { connectionWords, describePair, ipFamily, selectedPair, type StatsLike } from './candidates.ts';

// Trimmed from a Chrome getStats() report of a data-channel-only connection (addresses replaced with
// documentation ranges).
const chromeReport = (over: { local?: Partial<StatsLike>; remote?: Partial<StatsLike> } = {}): StatsLike[] => [
  { id: 'P', type: 'peer-connection', dataChannelsOpened: 3, dataChannelsClosed: 0 },
  { id: 'D1', type: 'data-channel', label: 'popcornsync-bulk', dataChannelIdentifier: 11, state: 'open' },
  {
    id: 'T01',
    type: 'transport',
    bytesSent: 123456,
    bytesReceived: 654321,
    dtlsState: 'connected',
    iceState: 'connected',
    selectedCandidatePairId: 'CPabc_def',
    selectedCandidatePairChanges: 1,
  },
  {
    id: 'CPold_old',
    type: 'candidate-pair',
    transportId: 'T01',
    localCandidateId: 'Iold',
    remoteCandidateId: 'Iold2',
    state: 'failed',
    nominated: false,
  },
  {
    id: 'CPabc_def',
    type: 'candidate-pair',
    transportId: 'T01',
    localCandidateId: 'Iabc',
    remoteCandidateId: 'Idef',
    state: 'succeeded',
    nominated: true,
    currentRoundTripTime: 0.0234,
  },
  {
    id: 'Iabc',
    type: 'local-candidate',
    transportId: 'T01',
    address: '203.0.113.7',
    port: 50123,
    protocol: 'udp',
    candidateType: 'srflx',
    ...over.local,
  },
  {
    id: 'Idef',
    type: 'remote-candidate',
    transportId: 'T01',
    address: '198.51.100.20',
    port: 61000,
    protocol: 'udp',
    candidateType: 'prflx',
    ...over.remote,
  },
  { id: 'Iold', type: 'local-candidate', address: '192.0.2.1', protocol: 'udp', candidateType: 'host' },
  { id: 'Iold2', type: 'remote-candidate', address: 'x.local', protocol: 'udp', candidateType: 'host' },
];

describe('selectedPair', () => {
  it('follows transport.selectedCandidatePairId and classifies both ends', () => {
    const p = selectedPair(chromeReport())!;
    expect(p).toEqual({
      id: 'CPabc_def',
      local: { type: 'srflx', protocol: 'udp', family: 'IPv4', relayProtocol: null },
      remote: { type: 'prflx', protocol: 'udp', family: 'IPv4', relayProtocol: null },
      family: 'IPv4',
      relayed: false,
      currentRttMs: 23.4,
    });
    expect(connectionWords(p)).toBe('direct (peer to peer)');
    expect(describePair(p)).toBe('srflx/udp -> prflx/udp, IPv4');
  });

  it('never copies addresses into the result', () => {
    const json = JSON.stringify(selectedPair(chromeReport()));
    expect(json).not.toContain('203.0.113.7');
    expect(json).not.toContain('198.51.100.20');
    expect(json).not.toContain('50123');
  });

  it('marks a pair with a relay candidate as relayed', () => {
    const p = selectedPair(chromeReport({ local: { candidateType: 'relay', relayProtocol: 'tls', protocol: 'udp' } }))!;
    expect(p.relayed).toBe(true);
    expect(connectionWords(p)).toBe('relayed (through a TURN server)');
    expect(describePair(p)).toBe('relay/udp (relay via tls) -> prflx/udp, IPv4');
  });

  it('IPv6 over TCP, and a hidden remote address falls back to the local family', () => {
    const p = selectedPair(
      chromeReport({
        local: { address: '2001:db8::1', protocol: 'tcp', candidateType: 'host' },
        remote: { address: '', protocol: 'tcp', candidateType: 'prflx' },
      }),
    )!;
    expect(p.local).toMatchObject({ type: 'host', protocol: 'tcp', family: 'IPv6' });
    expect(p.remote.family).toBe('unknown');
    expect(p.family).toBe('IPv6');
  });

  it('host to host over mDNS names on one machine', () => {
    const p = selectedPair(
      chromeReport({
        local: { address: '1f2e3d4c-aaaa-bbbb-cccc-000011112222.local', candidateType: 'host' },
        remote: { address: '5a6b7c8d-aaaa-bbbb-cccc-000011112222.local', candidateType: 'host' },
      }),
    )!;
    expect(p.family).toBe('mDNS');
    expect(p.relayed).toBe(false);
  });

  it('falls back to a nominated, succeeded pair when there is no transport entry', () => {
    const report = chromeReport().filter((s) => s.type !== 'transport');
    expect(selectedPair(report)?.id).toBe('CPabc_def');
  });

  it('returns null before any pair is selected', () => {
    const report = chromeReport()
      .filter((s) => s.type !== 'transport')
      .map((s) => (s.type === 'candidate-pair' ? { ...s, nominated: false, state: 'in-progress' } : s));
    expect(selectedPair(report)).toBeNull();
    expect(connectionWords(null)).toBe('unknown');
  });

  it('accepts a Map-like iterable such as RTCStatsReport.values()', () => {
    const m = new Map(chromeReport().map((s) => [s.id, s]));
    expect(selectedPair(m.values())?.id).toBe('CPabc_def');
  });
});

describe('ipFamily', () => {
  it.each([
    ['192.168.1.20', 'IPv4'],
    ['[2001:db8::2]', 'IPv6'],
    ['fe80::1%en0', 'IPv6'],
    ['abcd.local', 'mDNS'],
    ['', 'unknown'],
    [null, 'unknown'],
  ])('%s -> %s', (addr, fam) => {
    expect(ipFamily(addr)).toBe(fam);
  });
});
