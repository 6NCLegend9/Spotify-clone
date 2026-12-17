import type { ReactNode } from "react";

export interface PlaybackClockStore {
  read: () => { position: number; duration: number };
  subscribe: (listener: () => void) => () => void;
}

export interface PlayerTrack {
  id: string;
  title: string;
  channel?: string;
  channelId?: string;
  artists?: { name: string; channelId?: string }[];
  thumbnail?: string;
  queueEntryId?: string;
  queueSource?: "user" | "context";
}

export interface PlayerDockProps {
  track: PlayerTrack;
  playing: boolean;
  position: number;
  duration: number;
  disabled?: boolean;
  playDisabled?: boolean;
  nextDisabled?: boolean;
  shuffle: boolean;
  repeat: boolean;
  repeatOne?: boolean;
  onShuffle: () => void;
  onRepeat: () => void;
  onPlayPause: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onSeek: (position: number) => void;
  favourite?: ReactNode;
  trackActions?: ReactNode;
  volume?: ReactNode;
  qualityControl?: ReactNode;
  queue: PlayerTrack[];
  queueSearch?: ReactNode;
  onQueueEdit?: (edit: {
    kind: "move" | "reorder" | "remove" | "clear";
    id?: string;
    index?: number;
    direction?: number;
    toIndex?: number;
  }) => void;
  onQueueUndo?: () => void;
  canUndoQueue?: boolean;
  onSaveQueue?: (name: string) => Promise<void>;
  onSelect: (track: PlayerTrack) => void;
  onPip: () => void;
  pipActive: boolean;
  pipLabel: string;
  pipDisabled?: boolean;
  videoAvailable?: boolean;
  playbackClock?: PlaybackClockStore;
  onLyrics?: () => void;
}
