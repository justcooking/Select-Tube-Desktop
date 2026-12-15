import type { AudioTrack, ResolvedVideoStream, StreamOption } from "../types";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function isMediaTypeSupported(mimeType: string, codecs: string): boolean {
  if (typeof window === "undefined" || typeof MediaSource === "undefined") {
    return false;
  }
  try {
    return MediaSource.isTypeSupported(`${mimeType}; codecs="${codecs}"`);
  } catch {
    return false;
  }
}

export function isDashVideoStream(s: StreamOption): boolean {
  return Boolean(
    !s.isMuxed &&
      s.videoUrl &&
      s.mimeType &&
      s.codecs &&
      s.initRange &&
      s.indexRange &&
      s.indexRange.end > s.indexRange.start
  );
}

export function isDashAudioTrack(a: AudioTrack): boolean {
  return Boolean(
    a.url &&
      a.mimeType &&
      a.codecs &&
      a.initRange &&
      a.indexRange &&
      a.indexRange.end > a.indexRange.start
  );
}

export interface BuiltDashManifest {
  xml: string;
  videoStreamIds: Set<string>;
}

/**
 * Builds an in-memory MPEG-DASH MPD manifest pairing all MSE-compatible
 * adaptive video streams with the best DASH audio track(s).
 */
export function buildDashManifest(resolved: ResolvedVideoStream): BuiltDashManifest | null {
  if (!resolved.durationSeconds || resolved.durationSeconds <= 0) {
    return null;
  }

  const audioCandidates = (resolved.audioTracks ?? []).filter(
    (a) => isDashAudioTrack(a) && isMediaTypeSupported(a.mimeType, a.codecs)
  );
  if (audioCandidates.length === 0) {
    return null;
  }

  const videoCandidates = resolved.streams.filter(
    (s) =>
      isDashVideoStream(s) &&
      s.mimeType &&
      s.codecs &&
      isMediaTypeSupported(s.mimeType, s.codecs)
  );
  if (videoCandidates.length === 0) {
    return null;
  }

  // Group video representations by container mimeType (video/mp4, video/webm)
  const videoByMime = new Map<string, StreamOption[]>();
  for (const vs of videoCandidates) {
    const mime = vs.mimeType!;
    const list = videoByMime.get(mime) ?? [];
    list.push(vs);
    videoByMime.set(mime, list);
  }

  // Use the top audio track per container mimeType (preferring M4A first)
  const audioByMime = new Map<string, AudioTrack[]>();
  for (const at of audioCandidates) {
    const list = audioByMime.get(at.mimeType) ?? [];
    list.push(at);
    audioByMime.set(at.mimeType, list);
  }

  const durationSec = Math.max(1, resolved.durationSeconds).toFixed(3);
  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT${durationSec}S" minBufferTime="PT1.5S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">`,
    `  <Period id="0" duration="PT${durationSec}S">`,
  ];

  let setIdx = 0;
  for (const [mime, reps] of videoByMime.entries()) {
    lines.push(
      `    <AdaptationSet id="${setIdx++}" contentType="video" mimeType="${escapeXml(
        mime
      )}" segmentAlignment="true" startWithSAP="1">`
    );
    for (const s of reps) {
      const width = s.width && s.width > 0 ? s.width : Math.round((s.height * 16) / 9);
      const fps = s.fps && s.fps > 0 ? s.fps : 30;
      const bw = s.bitrate && s.bitrate > 0 ? s.bitrate : s.height * 2200;
      lines.push(
        `      <Representation id="${escapeXml(s.id)}" codecs="${escapeXml(
          s.codecs!
        )}" width="${width}" height="${s.height}" frameRate="${fps}" bandwidth="${bw}">`
      );
      lines.push(`        <BaseURL>${escapeXml(s.videoUrl)}</BaseURL>`);
      lines.push(
        `        <SegmentBase indexRange="${s.indexRange!.start}-${s.indexRange!.end}">`
      );
      lines.push(
        `          <Initialization range="${s.initRange!.start}-${s.initRange!.end}" />`
      );
      lines.push(`        </SegmentBase>`);
      lines.push(`      </Representation>`);
    }
    lines.push(`    </AdaptationSet>`);
  }

  for (const [mime, tracks] of audioByMime.entries()) {
    lines.push(
      `    <AdaptationSet id="${setIdx++}" contentType="audio" mimeType="${escapeXml(
        mime
      )}" segmentAlignment="true" startWithSAP="1">`
    );
    for (const a of tracks) {
      const bw = a.bitrate > 0 ? a.bitrate : 128000;
      lines.push(
        `      <Representation id="${escapeXml(a.id)}" codecs="${escapeXml(
          a.codecs
        )}" bandwidth="${bw}">`
      );
      lines.push(`        <BaseURL>${escapeXml(a.url)}</BaseURL>`);
      lines.push(
        `        <SegmentBase indexRange="${a.indexRange!.start}-${a.indexRange!.end}">`
      );
      lines.push(
        `          <Initialization range="${a.initRange!.start}-${a.initRange!.end}" />`
      );
      lines.push(`        </SegmentBase>`);
      lines.push(`      </Representation>`);
    }
    lines.push(`    </AdaptationSet>`);
  }

  lines.push(`  </Period>`);
  lines.push(`</MPD>`);

  return {
    xml: lines.join("\n"),
    videoStreamIds: new Set(videoCandidates.map((s) => s.id)),
  };
}
