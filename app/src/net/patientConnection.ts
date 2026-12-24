// An RTCPeerConnection for trystero, which looks up the other side's certificate fingerprint the moment its data
// channel opens. On a fast line Chrome can report the channel open some milliseconds before remoteDescription is
// filled in (measured: 4 of 194 connections on one computer). trystero then took a good connection for a forged one
// ("DTLS fingerprint missing") and closed it, and the other side waited 23 s for nothing. So a channel's 'open' is
// held back until the description is there.
//
// It also tells when a handshake gets a step further (trystero does not): a connection made, for an offer or an
// answer, or the other side's description applied. The latter only happens when someone is really there.

export function patientConnection(Base: typeof RTCPeerConnection, onStep: (came: RTCSessionDescriptionInit | null) => void = () => undefined): typeof RTCPeerConnection {
  return class extends Base {
    private readonly early: RTCDataChannel[] = [];

    constructor(configuration?: RTCConfiguration) {
      super(configuration);
      onStep(null);
    }

    override createDataChannel(label: string, options?: RTCDataChannelInit): RTCDataChannel {
      const channel = super.createDataChannel(label, options);
      // The first listener, so it can keep the event from the others.
      channel.addEventListener('open', (e) => {
        if (this.remoteDescription) return;
        e.stopImmediatePropagation();
        this.early.push(channel);
      });
      return channel;
    }

    override async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
      await super.setRemoteDescription(description);
      onStep(description);
      for (const channel of this.early.splice(0)) if (channel.readyState === 'open') channel.dispatchEvent(new Event('open'));
    }
  };
}
