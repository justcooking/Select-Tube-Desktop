export interface MediaAudioGraph {
  ctx: AudioContext;
  analyser: AnalyserNode;
  timeData: Uint8Array<ArrayBuffer>;
  freqData: Uint8Array<ArrayBuffer>;
}

const audioGraphByElement = new WeakMap<HTMLMediaElement, MediaAudioGraph>();

export function getOrCreateAudioGraph(el: HTMLMediaElement): MediaAudioGraph | null {
  const existing = audioGraphByElement.get(el);
  if (existing) {
    if (existing.ctx.state === "suspended") {
      void existing.ctx.resume().catch(() => {});
    }
    return existing;
  }
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const source = ctx.createMediaElementSource(el);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;
    source.connect(analyser);
    analyser.connect(ctx.destination);
    const timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    const freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    const graph: MediaAudioGraph = { ctx, analyser, timeData, freqData };
    audioGraphByElement.set(el, graph);
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
    return graph;
  } catch {
    return null;
  }
}
