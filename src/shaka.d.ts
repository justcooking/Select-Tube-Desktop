declare module "shaka-player/dist/shaka-player.compiled.js" {
  export interface ShakaTrack {
    id: number;
    active: boolean;
    type: string;
    bandwidth: number;
    width: number | null;
    height: number | null;
    frameRate: number | null;
    videoCodec: string | null;
    audioCodec: string | null;
    originalVideoId: string | null;
    originalAudioId: string | null;
  }

  export interface ShakaPlayerInstance {
    attach(mediaElement: HTMLMediaElement, initializeMediaSource?: boolean): Promise<void>;
    detach(): Promise<void>;
    load(assetUri: string, startTime?: number | null, mimeType?: string): Promise<void>;
    unload(initializeMediaSource?: boolean): Promise<void>;
    destroy(): Promise<void>;
    configure(config: Record<string, unknown>): boolean;
    getVariantTracks(): ShakaTrack[];
    selectVariantTrack(track: ShakaTrack, clearBuffer?: boolean, safeMargin?: number): void;
    addEventListener(type: string, listener: (event: Event) => void): void;
    removeEventListener(type: string, listener: (event: Event) => void): void;
  }

  export interface ShakaNamespace {
    polyfill: {
      installAll(): void;
    };
    Player: {
      new (mediaElement?: HTMLMediaElement): ShakaPlayerInstance;
      isBrowserSupported(): boolean;
    };
  }

  const shaka: ShakaNamespace;
  export default shaka;
}
