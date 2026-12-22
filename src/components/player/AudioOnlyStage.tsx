import React, { useEffect, useRef } from "react";
import { ChevronDown, Video } from "lucide-react";
import { getOrCreateAudioGraph } from "../../lib/audioGraph";

interface AudioOnlyStageProps {
  title: string;
  channelName: string;
  channelId?: string;
  thumbnailUrl: string;
  chapterTitle?: string | null;
  speed: number;
  audioLangTag?: string | null;
  skipSilence: boolean;
  isPlaying: boolean;
  canAnalyseAudio: boolean;
  getMediaElement: () => HTMLMediaElement | null;
  onShowVideo: () => void;
  onMinimize: () => void;
  onOpenChannel?: (channelId: string, channelName?: string) => void;
}

const BAR_COUNT = 28;

export const AudioOnlyStage: React.FC<AudioOnlyStageProps> = ({
  title,
  channelName,
  channelId,
  thumbnailUrl,
  chapterTitle,
  speed,
  audioLangTag,
  skipSilence,
  isPlaying,
  canAnalyseAudio,
  getMediaElement,
  onShowVideo,
  onMinimize,
  onOpenChannel,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return;

    const dpr = window.devicePixelRatio || 1;
    const width = 260;
    const height = 28;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx2d.scale(dpr, dpr);

    let rafId = 0;
    const smoothed = new Float32Array(BAR_COUNT);

    const drawBars = (levels: Float32Array) => {
      ctx2d.clearRect(0, 0, width, height);
      const gap = 3;
      const barWidth = (width - gap * (BAR_COUNT - 1)) / BAR_COUNT;
      for (let i = 0; i < BAR_COUNT; i++) {
        const level = levels[i];
        const barH = Math.max(2.5, Math.min(height, level * height));
        const x = i * (barWidth + gap);
        const y = height - barH;
        const alpha = isPlaying ? 0.36 + level * 0.64 : 0.22;
        ctx2d.fillStyle = `rgba(244, 244, 246, ${alpha.toFixed(2)})`;
        if (typeof ctx2d.roundRect === "function") {
          ctx2d.beginPath();
          ctx2d.roundRect(x, y, barWidth, barH, Math.min(2, barWidth / 2));
          ctx2d.fill();
        } else {
          ctx2d.fillRect(x, y, barWidth, barH);
        }
      }
    };

    if (!isPlaying) {
      drawBars(smoothed);
      return;
    }

    const mediaEl = canAnalyseAudio ? getMediaElement() : null;
    const graph = mediaEl ? getOrCreateAudioGraph(mediaEl) : null;

    const tick = () => {
      if (graph) {
        graph.analyser.getByteFrequencyData(graph.freqData);
        // Focus on vocal + mid-range bins (indices 1..64) for clean speech/music response
        const usableBins = Math.min(64, graph.freqData.length);
        const step = usableBins / BAR_COUNT;
        for (let i = 0; i < BAR_COUNT; i++) {
          const idx = Math.min(usableBins - 1, Math.floor(i * step) + 1);
          const raw = graph.freqData[idx] / 255;
          const boosted = Math.min(1, Math.pow(raw, 0.85) * 1.15);
          smoothed[i] = smoothed[i] * 0.68 + boosted * 0.32;
        }
      } else {
        const t = performance.now() * 0.004;
        for (let i = 0; i < BAR_COUNT; i++) {
          const wave =
            0.18 +
            0.14 * Math.sin(t + i * 0.45) +
            0.1 * Math.cos(t * 1.4 - i * 0.25);
          smoothed[i] = Math.max(0.08, Math.min(0.6, wave));
        }
      }
      drawBars(smoothed);
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [isPlaying, canAnalyseAudio, getMediaElement]);

  const metaItems = [
    isPlaying ? "AUDIO ONLY" : "PAUSED",
    `${speed.toFixed(2)}x`,
    audioLangTag ? audioLangTag.toUpperCase() : null,
    skipSilence ? "SKIP SILENCE" : null,
  ].filter(Boolean);

  return (
    <div className="audio-desk-wrap" onClick={(e) => e.stopPropagation()}>
      <div
        className="audio-desk-ambient"
        style={{ backgroundImage: `url(${thumbnailUrl})` }}
        aria-hidden="true"
      />
      <div className="audio-desk-vignette" aria-hidden="true" />

      <div className="audio-desk-stage">
        <div className="audio-desk-art">
          <img src={thumbnailUrl} alt={title} />
        </div>

        <div className="audio-desk-info">
          <div className="audio-desk-kicker mono">
            <span className={`audio-desk-dot ${isPlaying ? "live" : ""}`} />
            <span>{metaItems.join(" · ")}</span>
          </div>

          <h2 className="audio-desk-title">{title}</h2>

          <div className="audio-desk-sub">
            {channelId && onOpenChannel ? (
              <button
                type="button"
                className="channel-inline-link"
                onClick={() => onOpenChannel(channelId, channelName)}
              >
                {channelName}
              </button>
            ) : (
              <span>{channelName}</span>
            )}
            {chapterTitle && (
              <span className="audio-desk-chapter">· {chapterTitle}</span>
            )}
          </div>

          <div className="audio-desk-eq">
            <canvas
              ref={canvasRef}
              style={{ width: 260, height: 28, display: "block" }}
            />
          </div>

          <div className="audio-desk-actions">
            <button type="button" className="btn btn-primary" onClick={onShowVideo}>
              <Video size={14} /> Show Video
            </button>
            <button type="button" className="btn" onClick={onMinimize}>
              <ChevronDown size={14} /> Mini-Player
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
