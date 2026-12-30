export interface VoiceRoomParticipant {
  participantScopedId: string;
  displayName: string;
  micEnabled: boolean;
  cameraEnabled: boolean;
  screenEnabled: boolean;
}

export interface VoiceSessionSnapshot {
  state: "disconnected" | "connecting" | "connected";
  roomKey: string | null;
  localMicEnabled: boolean;
  localCameraEnabled: boolean;
  localScreenEnabled: boolean;
  participants: VoiceRoomParticipant[];
}

export interface VoiceRoomJoinOptions {
  roomKey: string;
  audio?: boolean;
  video?: boolean;
}

export const EMPTY_VOICE_SESSION_SNAPSHOT: VoiceSessionSnapshot = {
  state: "disconnected",
  roomKey: null,
  localMicEnabled: false,
  localCameraEnabled: false,
  localScreenEnabled: false,
  participants: [],
};

export function normalizeVoiceRoomKey(raw: string): string {
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (
    trimmed.length === 0 ||
    trimmed.length > 64 ||
    trimmed.includes("..") ||
    !/^[a-zA-Z0-9._:-]+$/.test(trimmed)
  ) {
    throw new Error("roomKey must be 1..64 safe ASCII characters ([a-zA-Z0-9._:-], no '..')");
  }
  return trimmed;
}
