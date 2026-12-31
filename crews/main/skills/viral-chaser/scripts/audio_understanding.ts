import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)
const SOURCE_SCRIPT = fileURLToPath(new URL("../../../../../skills/_shared/audio_understanding.py", import.meta.url))
const SCRIPT = existsSync(SOURCE_SCRIPT) ? SOURCE_SCRIPT : join(
  process.env.OPENCLAW_STATE_DIR || join(homedir(), ".openclaw"), "skills", "_shared", "audio_understanding.py",
)

export interface AudioAnalysisResult {
  status: "ok" | "skipped" | "failed"
  model?: string
  timing?: "estimated"
  analysis?: Record<string, unknown>
  durationSeconds?: number
  truncated?: boolean
  audioPath?: string
  file?: string
  reason?: string
  error?: string
}

export async function understandAudio(media: string, outputDir: string): Promise<AudioAnalysisResult> {
  try {
    const { stdout } = await execFileAsync("python3", [SCRIPT, media, "--output-dir", outputDir], {
      timeout: 460_000, maxBuffer: 5 * 1024 * 1024,
    })
    const result = JSON.parse(stdout)
    if (!result || !["ok", "skipped", "failed"].includes(result.status) ||
        (result.status === "ok" && (!result.analysis || typeof result.analysis !== "object"))) {
      throw new Error("Invalid audio analysis result")
    }
    return result
  } catch {
    return { status: "failed", reason: "AUDIO_UNDERSTANDING_FAILED", error: "音频理解进程失败或返回无效结果" }
  }
}
