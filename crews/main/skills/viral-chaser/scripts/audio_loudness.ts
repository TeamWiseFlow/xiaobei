/** 量测音轨响度：整体 LUFS / 真峰值 / LRA，以及口播段与句间空档的电平差。 */
import { execFile } from "node:child_process"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

export type LoudnessStats = {
  status: "ok" | "failed"
  integratedLufs?: number | null
  truePeakDbtp?: number | null
  lra?: number | null
  speechMeanDb?: number | null
  gapMeanDb?: number | null
  speechGapDiffDb?: number | null
  speechWindows?: number
  gapWindows?: number
  error?: string
}

async function measureLoudnorm(file: string): Promise<{ i: number; tp: number; lra: number } | null> {
  try {
    const { stderr } = await execFileAsync("ffmpeg", [
      "-hide_banner", "-nostats", "-i", file,
      "-af", "loudnorm=print_format=json", "-f", "null", "-",
    ], { timeout: 120_000, maxBuffer: 8 * 1024 * 1024 })
    const idx = stderr.indexOf('"input_i"')
    if (idx < 0) return null
    const start = stderr.lastIndexOf("{", idx)
    const end = stderr.indexOf("}", idx)
    if (start < 0 || end < 0) return null
    const data = JSON.parse(stderr.slice(start, end + 1))
    const i = Number(data.input_i)
    const tp = Number(data.input_tp)
    const lra = Number(data.input_lra)
    if (!Number.isFinite(i) || !Number.isFinite(tp)) return null
    return { i, tp, lra: Number.isFinite(lra) ? lra : 0 }
  } catch {
    return null
  }
}

async function measureWindowMean(file: string, start: number, duration: number): Promise<number | null> {
  if (duration < 0.12) return null
  try {
    const { stderr } = await execFileAsync("ffmpeg", [
      "-hide_banner", "-nostats", "-ss", start.toFixed(2), "-t", duration.toFixed(2),
      "-i", file, "-af", "volumedetect", "-f", "null", "-",
    ], { timeout: 60_000, maxBuffer: 2 * 1024 * 1024 })
    const m = /mean_volume:\s*(-?[\d.]+) dB/.exec(stderr)
    if (!m) return null
    const v = Number(m[1])
    return Number.isFinite(v) ? v : null
  } catch {
    return null
  }
}

/** 依据时间区间算平均电平（忽略 −70 dB 以下的死静音窗口）。 */
function meanOf(values: number[]): number | null {
  const usable = values.filter(v => v > -70)
  if (!usable.length) return null
  return usable.reduce((a, b) => a + b, 0) / usable.length
}

export async function measureLoudness(
  file: string,
  segments: Array<{ start: number; end: number }>,
): Promise<LoudnessStats> {
  const base = await measureLoudnorm(file)
  if (!base) return { status: "failed", error: "loudnorm measurement failed" }

  const speech: number[] = []
  let speechWindows = 0
  for (const seg of segments) {
    if (!Number.isFinite(seg.start) || !Number.isFinite(seg.end)) continue
    if (seg.end - seg.start < 0.25) continue
    const v = await measureWindowMean(file, seg.start, seg.end - seg.start)
    if (v !== null) { speech.push(v); speechWindows += 1 }
  }

  const gaps: number[] = []
  let gapWindows = 0
  for (let i = 0; i + 1 < segments.length; i++) {
    const start = segments[i].end
    const end = segments[i + 1].start
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue
    if (end - start < 0.25) continue
    const v = await measureWindowMean(file, start, end - start)
    if (v !== null) { gaps.push(v); gapWindows += 1 }
  }

  const speechMean = meanOf(speech)
  const gapMean = meanOf(gaps)
  const diff = speechMean !== null && gapMean !== null ? speechMean - gapMean : null

  return {
    status: "ok",
    integratedLufs: base.i,
    truePeakDbtp: base.tp,
    lra: base.lra,
    speechMeanDb: speechMean,
    gapMeanDb: gapMean,
    speechGapDiffDb: diff,
    speechWindows,
    gapWindows,
  }
}
