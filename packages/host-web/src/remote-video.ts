export type RemoteVideoTrackSource = "camera" | "screen";
export type VideoFitName = "cover" | "contain";
export type VideoQualityName = "auto" | "low" | "medium" | "high";

export interface RemoteVideoTrackDescriptor {
  trackId: string;
  participantScopedId: string;
  displayName: string;
  source: RemoteVideoTrackSource;
  enabled: boolean;
  muted: boolean;
  width?: number;
  height?: number;
  isSpeaking?: boolean;
}

export interface RemoteVideoTracksSnapshot {
  callActive: boolean;
  tracks: RemoteVideoTrackDescriptor[];
}

export interface BoundVideoTileInfo {
  nodeId: number;
  trackId: string | null;
  fit: VideoFitName;
  mirror: boolean;
  quality: VideoQualityName;
  state: "idle" | "bound" | "active" | "unavailable" | "denied";
}

export interface RemoteVideoAttachBinding {
  nodeId: number;
  trackId: string | null;
  fit: VideoFitName;
  mirror: boolean;
  quality: VideoQualityName;
}

export function isRemoteVideoTrackAuthorized(
  snapshot: RemoteVideoTracksSnapshot,
  trackId: string,
  sfuRemoteVideoEnabled: boolean
): boolean {
  if (!sfuRemoteVideoEnabled || !snapshot.callActive || !trackId) {
    return false;
  }
  return snapshot.tracks.some(
    (track) => track.enabled && !track.muted && track.trackId === trackId
  );
}
