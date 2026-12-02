import React, { useEffect, useRef } from 'react';

interface AudioVisualizerProps {
  /** Shared DSP analyser tap from PlayerContext (the ONE analyser on the
   * playback chain). Never create a MediaElementSource here: an <audio>
   * element allows exactly one, and the player owns it. */
  getAnalyser: () => AnalyserNode | null;
  isPlaying: boolean;
  className?: string;
  barColor?: string;
  /** Sonora VisualizerStyle parity (ui/src/visualizer.rs): which layers draw. */
  visualStyle?: 'none' | 'bars' | 'wave' | 'both';
  /** Sonora `visualizer_absolute`: ignore the volume slider and draw the track
   * at its own level (compensate the post-gain tap by 1/volume). */
  absolute?: boolean;
  /** Current output volume 0..1 (used only when `absolute` is on). */
  volume?: number;
}

// ─── Sonora spectrum mapping (music/src/spectrum.rs) ─────────────────────────
// 32 log-spaced bands from 100 Hz to 6 kHz. Sonora FFTs 2048 frames (Hann
// window, `hann_window()`) at the track's own rate and splits the spectrum
// at log-spaced edges (`band_edges`): each band keeps the loudest bin in
// [lo, hi). Levels are smoothed per band with ATTACK=0.9 when rising and
// DECAY=0.12 when falling so the bars react fast and settle slow.
const N_BANDS = 32;
const MIN_FREQ = 100;
const MAX_FREQ = 6_000;
const ATTACK = 0.9;
const DECAY = 0.12;

// Log-spaced band edges mapped to FFT bins, cached per (fftSize, sampleRate).
let edgesCache: { key: string; edges: number[] } | null = null;
function bandEdges(analyser: AnalyserNode): number[] {
  const fft = analyser.fftSize || 2048;
  const rate = analyser.context?.sampleRate || 44100;
  const key = `${fft}:${rate}`;
  if (edgesCache && edgesCache.key === key) return edgesCache.edges;

  const nyquist = rate / 2;
  const maxFreq = Math.min(MAX_FREQ, nyquist);
  // spectrum.rs: min_freq = MIN_FREQ.min(max_freq * 0.5).max(1.)
  const minFreq = Math.min(MIN_FREQ, maxFreq * 0.5);
  const binHz = rate / fft;

  const edges: number[] = [];
  for (let i = 0; i <= N_BANDS; i++) {
    const t = i / N_BANDS;
    const freq = minFreq * Math.pow(maxFreq / minFreq, t);
    edges.push(Math.max(1, Math.min(fft / 2 - 1, Math.floor(freq / binHz))));
  }
  edgesCache = { key, edges };
  return edges;
}

export const AudioVisualizer: React.FC<AudioVisualizerProps> = ({
  getAnalyser,
  isPlaying,
  className,
  barColor = '#FF0436',
  visualStyle = 'bars',
  absolute = false,
  volume = 1,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const animationFrameId = useRef<number | null>(null);
  // Per-band smoothed levels (spectrum.rs ATTACK/DECAY), sized to N_BANDS.
  const smoothedRef = useRef<number[]>([]);
  const styleRef = useRef(visualStyle);
  styleRef.current = visualStyle;
  const absRef = useRef(absolute);
  absRef.current = absolute;
  const volRef = useRef(volume);
  volRef.current = volume;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let isSubscribed = true;

    const renderVisualizer = () => {
      if (!isSubscribed) return;
      if (document.visibilityState === 'hidden') {
        animationFrameId.current = requestAnimationFrame(renderVisualizer);
        return;
      }
      animationFrameId.current = requestAnimationFrame(renderVisualizer);

      const analyser = getAnalyser();
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      if (!analyser || !isPlaying) {
        // Subtle ambient idle line
        ctx.fillStyle = 'rgba(250, 45, 72, 0.25)';
        ctx.fillRect(0, height / 2 - 1, width, 2);
        return;
      }

      const edges = bandEdges(analyser);
      if (smoothedRef.current.length !== N_BANDS) {
        smoothedRef.current = Array(N_BANDS).fill(0);
      }
      const smoothed = smoothedRef.current;
      const style = styleRef.current;
      // Sonora `visualizer_absolute`: the tap sits after the gain, so undo it.
      const gainUndo = absRef.current ? 1 / Math.max(0.05, volRef.current || 1) : 1;

      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(dataArray);

      const barWidth = width / N_BANDS;

      const gradient = ctx.createLinearGradient(0, height, 0, 0);
      gradient.addColorStop(0, barColor);
      gradient.addColorStop(1, '#FF4E6B');

      const levels: number[] = [];
      for (let b = 0; b < N_BANDS; b++) {
        const lo = edges[b];
        const hi = Math.max(lo + 1, edges[b + 1]);
        // Loudest bin in [lo, hi) — same choice as Sonora's fold(f32::max).
        let peak = 0;
        for (let i = lo; i < hi && i < dataArray.length; i++) {
          const v = dataArray[i] / 255;
          if (v > peak) peak = v;
        }
        // spectrum.rs: smoothed += (target - smoothed) * rate, rate = ATTACK
        // when target is above the smoothed level, DECAY below.
        const rate = peak > smoothed[b] ? ATTACK : DECAY;
        smoothed[b] += (peak - smoothed[b]) * rate;

        const level = Math.sqrt(Math.max(0, Math.min(1, smoothed[b] * gainUndo)));
        levels.push(Math.min(1, level));
      }

      const showBars = style === 'bars' || style === 'both';
      const showWave = style === 'wave' || style === 'both';
      // Sonora ride/bedded: Both sinks the bars to make room for the line.
      const ride = style === 'both' ? 0.4 : 0;
      const bedded = style === 'both' ? 0.55 : 1;

      if (showBars) {
        let x = 0;
        ctx.globalAlpha = style === 'both' ? 0.32 * bedded + 0.05 : 0.9;
        ctx.fillStyle = gradient;
        for (let b = 0; b < N_BANDS; b++) {
          const barHeight = (levels[b] / (1 + ride)) * height;
          ctx.beginPath();
          ctx.roundRect(x, height - barHeight, barWidth - 2, Math.max(1, barHeight), [2, 2, 0, 0]);
          ctx.fill();
          x += barWidth;
        }
        ctx.globalAlpha = 1;
      }

      if (showWave) {
        // Catmull-Rom-ish smooth line through band crests (Sonora wave()).
        const pts = levels.map((l, i) => ({
          x: barWidth * (i + 0.5),
          y: height - 2 - l * (height - 6),
        }));
        // Fill under the line.
        const fill = ctx.createLinearGradient(0, height, 0, 0);
        fill.addColorStop(0, barColor + '14');
        fill.addColorStop(1, barColor + '38');
        ctx.beginPath();
        ctx.moveTo(0, height);
        pts.forEach((p) => ctx.lineTo(p.x, p.y));
        ctx.lineTo(width, height);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
        // Glow pass.
        ctx.save();
        ctx.shadowColor = barColor;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.strokeStyle = barColor;
        ctx.globalAlpha = 0.9;
        ctx.lineWidth = 2.4;
        ctx.stroke();
        ctx.restore();
        // Crisp core line.
        ctx.beginPath();
        pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.strokeStyle = barColor;
        ctx.globalAlpha = 0.64;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    };

    renderVisualizer();
    return () => {
      isSubscribed = false;
      if (animationFrameId.current) cancelAnimationFrame(animationFrameId.current);
    };
  }, [getAnalyser, isPlaying]);

  return <canvas ref={canvasRef} className={className} width={600} height={120} />;
};