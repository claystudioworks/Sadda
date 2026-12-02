import { Track } from '../types';
import { createLogger } from '../utils/logger';

const wlog = createLogger('JamWebRTC');

// Free public STUN servers for NAT traversal
const ICE_SERVERS: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    { urls: 'stun:stun.services.mozilla.com' },
  ],
};

export interface WebRTCSignalPayload {
  type: 'webrtc_offer' | 'webrtc_answer' | 'webrtc_ice' | 'webrtc_stream_stopped';
  targetId: string;
  senderId: string;
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
  trackId?: string;
}

/**
  * Helper to determine if a track originates from a local disk file rather than a remote URL.
  */
export function isLocalTrack(track: Track | null): boolean {
  if (!track) return false;
  const url = track.audioUrl || '';
  const id = track.id || '';

  return (
    url.startsWith('file:') ||
    url.startsWith('blob:') ||
    url.includes(':\\') ||
    url.startsWith('/') ||
    id.startsWith('/') ||
    id.includes(':\\') ||
    id.startsWith('file:') ||
    id.startsWith('local_')
  );
}

/**
 * Capture an audio stream from an HTMLAudioElement or WebAudio API.
 */
export function getAudioMediaStream(audioElement: HTMLAudioElement): MediaStream | null {
  if (!audioElement) return null;

  // 1. Try native captureStream / mozCaptureStream (Firefox-only prefix)
  const el = audioElement as HTMLAudioElement & { captureStream?: () => MediaStream; mozCaptureStream?: () => MediaStream };
  if (el.captureStream) {
    try {
      const stream = el.captureStream();
      if (stream && stream.getAudioTracks().length > 0) {
        wlog.info('Captured media stream using native captureStream()');
        return stream;
      }
    } catch (err) {
      wlog.warn('Native captureStream error:', err);
    }
  }

  if (el.mozCaptureStream) {
    try {
      const stream = el.mozCaptureStream();
      if (stream && stream.getAudioTracks().length > 0) {
        wlog.info('Captured media stream using mozCaptureStream()');
        return stream;
      }
    } catch (err) {
      wlog.warn('mozCaptureStream error:', err);
    }
  }

  return null;
}

class JamWebRTCManager {
  // HOST: Map of guestId -> RTCPeerConnection
  private hostPeerConnections: Map<string, RTCPeerConnection> = new Map();

  // GUEST: RTCPeerConnection to Host
  private guestPeerConnection: RTCPeerConnection | null = null;
  private remoteAudioElement: HTMLAudioElement | null = null;

  // Signal dispatch callback to send WebRTC signaling payload over Supabase Realtime
  private sendSignalCallback: ((payload: WebRTCSignalPayload) => void) | null = null;

  // Active status
  private isStreamingActive = false;
  private activeLocalTrackId: string | null = null;

  public setSignalCallback(fn: (payload: WebRTCSignalPayload) => void) {
    this.sendSignalCallback = fn;
  }

  public getIsStreamingActive(): boolean {
    return this.isStreamingActive;
  }

  // ==========================================
  // HOST METHODS
  // ==========================================

  /**
   * Called by Host when a local file track starts playing.
   * Initializes P2P connections to all connected participants.
   */
  public async startHostLocalStream(
    audioElement: HTMLAudioElement,
    track: Track,
    participantIds: string[],
    currentUserId: string
  ): Promise<boolean> {
    this.stopHostStream();
    const mediaStream = getAudioMediaStream(audioElement);

    if (!mediaStream || mediaStream.getAudioTracks().length === 0) {
      wlog.warn('Failed to capture local audio media stream for WebRTC broadcast');
      return false;
    }

    const audioTrack = mediaStream.getAudioTracks()[0];
    this.isStreamingActive = true;
    this.activeLocalTrackId = track.id || track.t;
    wlog.info('Starting Host WebRTC Local Stream', { trackTitle: track.t, participantCount: participantIds.length });

    // Initiate offer to each participant (except self)
    for (const pId of participantIds) {
      if (pId === currentUserId) continue;
      await this.initiateHostPeerConnection(pId, audioTrack, currentUserId);
    }

    return true;
  }

  private async initiateHostPeerConnection(guestId: string, audioTrack: MediaStreamTrack, hostId: string) {
    wlog.info('Creating Host Peer Connection for guest', { guestId });

    if (this.hostPeerConnections.has(guestId)) {
      this.hostPeerConnections.get(guestId)?.close();
      this.hostPeerConnections.delete(guestId);
    }

    const pc = new RTCPeerConnection(ICE_SERVERS);
    this.hostPeerConnections.set(guestId, pc);

    pc.addTrack(audioTrack);

    pc.onicecandidate = (event) => {
      if (event.candidate && this.sendSignalCallback) {
        this.sendSignalCallback({
          type: 'webrtc_ice',
          targetId: guestId,
          senderId: hostId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.onconnectionstatechange = () => {
      wlog.info('Host PC connection state', { guestId, state: pc.connectionState });
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.hostPeerConnections.delete(guestId);
      }
    };

    try {
      const offer = await pc.createOffer({
        offerToReceiveAudio: false,
        offerToReceiveVideo: false,
      });
      await pc.setLocalDescription(offer);

      if (this.sendSignalCallback) {
        this.sendSignalCallback({
          type: 'webrtc_offer',
          targetId: guestId,
          senderId: hostId,
          sdp: offer,
          trackId: this.activeLocalTrackId || undefined,
        });
      }
    } catch (err) {
      wlog.error('Host createOffer error', { guestId, err });
    }
  }

  /**
   * Called by Host when a guest sends an SDP Answer.
   */
  public async handleGuestAnswer(senderId: string, sdp: RTCSessionDescriptionInit) {
    const pc = this.hostPeerConnections.get(senderId);
    if (!pc) {
      wlog.warn('Host received answer from unknown peer', { senderId });
      return;
    }
    try {
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      wlog.info('Host setRemoteDescription success for guest', { senderId });
    } catch (err) {
      wlog.error('Host setRemoteDescription error', err);
    }
  }

  /**
   * Called by Host when a guest sends an ICE Candidate.
   */
  public async handleGuestIce(senderId: string, candidate: RTCIceCandidateInit) {
    const pc = this.hostPeerConnections.get(senderId);
    if (pc && pc.remoteDescription) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        wlog.warn('Host addIceCandidate error', err);
      }
    }
  }

  /**
   * Stop Host Local Stream and notify participants.
   */
  public stopHostStream(currentUserId?: string) {
    if (!this.isStreamingActive && this.hostPeerConnections.size === 0) return;
    wlog.info('Stopping Host WebRTC Local Stream');

    this.hostPeerConnections.forEach((pc) => pc.close());
    this.hostPeerConnections.clear();
    this.isStreamingActive = false;
    this.activeLocalTrackId = null;

    if (currentUserId && this.sendSignalCallback) {
      this.sendSignalCallback({
        type: 'webrtc_stream_stopped',
        targetId: 'all',
        senderId: currentUserId,
      });
    }
  }

  // ==========================================
  // GUEST METHODS
  // ==========================================

  /**
   * Called by Guest when receiving an SDP Offer from Host.
   */
  public async handleHostOffer(hostId: string, guestId: string, sdp: RTCSessionDescriptionInit) {
    wlog.info('Guest handling host offer', { hostId });
    this.stopGuestStream();

    const pc = new RTCPeerConnection(ICE_SERVERS);
    this.guestPeerConnection = pc;

    pc.onicecandidate = (event) => {
      if (event.candidate && this.sendSignalCallback) {
        this.sendSignalCallback({
          type: 'webrtc_ice',
          targetId: hostId,
          senderId: guestId,
          candidate: event.candidate.toJSON(),
        });
      }
    };

    pc.ontrack = (event) => {
      wlog.info('Guest received WebRTC remote audio track', { streams: event.streams.length });
      if (event.streams && event.streams[0]) {
        this.attachGuestRemoteAudioStream(event.streams[0]);
      }
    };

    pc.onconnectionstatechange = () => {
      wlog.info('Guest PC connection state', { state: pc.connectionState });
      if (pc.connectionState === 'connected') {
        this.isStreamingActive = true;
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.stopGuestStream();
      }
    };

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(sdp));
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);

      if (this.sendSignalCallback) {
        this.sendSignalCallback({
          type: 'webrtc_answer',
          targetId: hostId,
          senderId: guestId,
          sdp: answer,
        });
      }
    } catch (err) {
      wlog.error('Guest handleHostOffer error', err);
    }
  }

  /**
   * Called by Guest when receiving an ICE candidate from Host.
   */
  public async handleHostIce(candidate: RTCIceCandidateInit) {
    if (this.guestPeerConnection && this.guestPeerConnection.remoteDescription) {
      try {
        await this.guestPeerConnection.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        wlog.warn('Guest addIceCandidate error', err);
      }
    }
  }

  private attachGuestRemoteAudioStream(stream: MediaStream) {
    if (!this.remoteAudioElement) {
      this.remoteAudioElement = new Audio();
      this.remoteAudioElement.autoplay = true;
    }
    this.remoteAudioElement.srcObject = stream;
    this.remoteAudioElement.play().catch((err) => {
      wlog.warn('Guest remote audio play error', err);
    });
  }

  /**
   * Stop Guest Stream playback.
   */
  public stopGuestStream() {
    wlog.info('Stopping Guest WebRTC Stream');
    if (this.remoteAudioElement) {
      this.remoteAudioElement.pause();
      this.remoteAudioElement.srcObject = null;
    }
    if (this.guestPeerConnection) {
      this.guestPeerConnection.close();
      this.guestPeerConnection = null;
    }
    this.isStreamingActive = false;
  }

  public cleanup() {
    this.stopHostStream();
    this.stopGuestStream();
  }
}

export const JamWebRTC = new JamWebRTCManager();
