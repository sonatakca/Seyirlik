import { spawn } from "node:child_process";
import { constants as osConstants, setPriority } from "node:os";
import { documentCues, parseSubtitleDocument } from "../subtitles/subtitleCues";

/** The longest clip anyone may cut, and the shortest worth a link. */
export const MAX_CLIP_MS = 120_000;
export const MIN_CLIP_MS = 1_000;

/**
 * A clip is something to send a friend, so it is sized for a phone and a chat
 * app rather than for the big screen: at most 1080p, H.264 and AAC in an MP4
 * whose index comes first, which every browser, WhatsApp and Telegram play
 * without asking for anything else. Two minutes at this ceiling stay under
 * about 120 MB; most scenes come out at a third of that.
 */
const MAX_WIDTH = 1920;
const MAX_HEIGHT = 1080;
const VIDEO_CRF = "21";
const VIDEO_MAXRATE = "8M";
const VIDEO_BUFSIZE = "16M";
const AUDIO_BITRATE = "160k";

/**
 * The encode shares the machine with the site, live conversions and the
 * worker. Three threads leave the rest of the box answering requests.
 */
const ENCODE_THREADS = "3";

/** Square pixels: an anamorphic source stores a narrower picture than it shows. */
const SQUARE_PIXELS = "scale=w=trunc(iw*sar/2)*2:h=ih,setsar=1";

/** Down to 1080p before anything expensive happens at full size. */
const FIT_DOWN = `scale=w='min(${MAX_WIDTH},iw)':h='min(${MAX_HEIGHT},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;

/**
 * PQ and HLG shown on an SDR screen look grey and flat. The same mapping the
 * saved frame uses (see `frameCapture.ts` for why Mobius), ending in the 4:2:0
 * limited-range BT.709 that H.264 players expect.
 */
const HDR_TO_SDR = [
  "zscale=t=linear:npl=100",
  "format=gbrpf32le",
  "zscale=p=bt709",
  "tonemap=tonemap=mobius:param=0.3:desat=0",
  "zscale=t=bt709:m=bt709:r=tv",
].join(",");

/**
 * The subtitle file is written next to the encode and named relatively, with
 * FFmpeg started in that folder: a Windows path's drive colon and backslashes
 * each need their own escaping inside a filter graph, and a relative name
 * needs none.
 */
export const CLIP_SUBTITLE_FILE = "clip.ass";

// The reference frame is 1920×802. libass scales the lettering by picture
// height. Calibri Light is a separate family on the Windows host.
const ASS_HEADER = `[Script Info]
ScriptType: v4.00+
PlayResX: 1920
PlayResY: 802
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Calibri Light,50,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,2,40,40,52,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text`;

// ASS alpha is transparency (4D gives 70% opacity). Only the lower
// copy gets blurred, at half the preview's 13px CSS shadow radius.
const SHADOW = String.raw`{\pos(960,754)\bord0\blur6.5\1c&H000000&\1a&H4D&}`;
const LETTERING = String.raw`{\pos(960,750)\bord1.75\3c&H000000&\3a&H4D&}`;

export interface ClipEncodePlan {
  picturePath: string;
  toneMap: boolean;
  /** Null for a title with no sound. */
  sound: {
    path: string;
    streamSpecifier: string;
    sharesPictureInput: boolean;
  } | null;
  startSeconds: number;
  durationSeconds: number;
  burnSubtitles: boolean;
  outputPath: string;
}

function seconds(value: number): string {
  return value.toFixed(3);
}

/**
 * The FFmpeg arguments for one clip.
 *
 * Each input is seeked on its own, before it is opened, so FFmpeg jumps to the
 * keyframe ahead of the clip and decodes forward from there; because the clip
 * is re-encoded, the frames before the start are decoded and dropped, and the
 * first frame of the clip is the one the viewer chose rather than the keyframe.
 */
export function buildClipEncodeArgs(plan: ClipEncodePlan): string[] {
  const args = [
    "-v",
    "error",
    "-nostdin",
    "-y",
    // Progress as key=value lines on stdout; the time encoded is `out_time_us`.
    "-progress",
    "pipe:1",
    "-nostats",
    "-ss",
    seconds(plan.startSeconds),
    "-i",
    plan.picturePath,
  ];

  let audioMap: string | null = null;
  if (plan.sound) {
    if (plan.sound.sharesPictureInput) {
      audioMap = `0:${plan.sound.streamSpecifier}`;
    } else {
      args.push("-ss", seconds(plan.startSeconds), "-i", plan.sound.path);
      audioMap = `1:${plan.sound.streamSpecifier}`;
    }
  }

  const filters = [
    SQUARE_PIXELS,
    FIT_DOWN,
    ...(plan.toneMap ? [HDR_TO_SDR] : []),
    ...(plan.burnSubtitles ? [`subtitles=filename=${CLIP_SUBTITLE_FILE}`] : []),
    "format=yuv420p",
  ];

  args.push(
    "-t",
    seconds(plan.durationSeconds),
    // `V`, not `v`: skips cover art muxed in as a video stream.
    "-map",
    "0:V:0",
    ...(audioMap ? ["-map", audioMap] : []),
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-sn",
    "-dn",
    "-vf",
    filters.join(","),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    VIDEO_CRF,
    "-maxrate",
    VIDEO_MAXRATE,
    "-bufsize",
    VIDEO_BUFSIZE,
    "-profile:v",
    "high",
    "-color_primaries",
    "bt709",
    "-color_trc",
    "bt709",
    "-colorspace",
    "bt709",
    "-threads",
    ENCODE_THREADS,
    ...(audioMap ? ["-c:a", "aac", "-b:a", AUDIO_BITRATE, "-ac", "2"] : []),
    // The index first, so a phone starts playing before the download ends.
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    plan.outputPath,
  );
  return args;
}

/** The poster: the selected frame (initially the first), as a JPEG a link preview can show. */
export function buildClipPosterArgs(
  clipPath: string,
  posterPath: string,
  seekSeconds = 0,
): string[] {
  return [
    "-v",
    "error",
    "-nostdin",
    "-y",
    "-ss",
    seekSeconds.toFixed(6),
    "-seek_timestamp",
    "1",
    "-i",
    clipPath,
    "-frames:v",
    "1",
    "-vf",
    "scale=w='min(1280,iw)':h=-2",
    "-q:v",
    "3",
    "-f",
    "image2",
    posterPath,
  ];
}

function assTime(centiseconds: number): string {
  const two = (n: number) => String(n).padStart(2, "0");
  const seconds = Math.floor(centiseconds / 100);
  return `${Math.floor(seconds / 3600)}:${two(Math.floor(seconds / 60) % 60)}:${two(seconds % 60)}.${two(centiseconds % 100)}`;
}

function assLine(line: string): string {
  return (
    line
      .replace(
        /<\/?(?:v|c|lang|ruby|rt|b|i|u|font)(?:[.\s][^>]*)?>|<\d[\d:.]*>/gi,
        "",
      )
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&nbsp;", "\u00a0")
      .replaceAll("&amp;", "&")
      // Keep literal backslashes from introducing ASS breaks or overrides.
      .replaceAll("\\", "\\\u200b")
      .replaceAll("{", "\\{")
      .replaceAll("}", "\\}")
  );
}

/**
 * The subtitles that fall inside the clip, moved to the clip's own clock, as
 * layered ASS for libass. A line already on screen when the clip starts is kept
 * from the clip's first frame; one still on screen at its end is cut there.
 * Empty when nothing is said during the clip.
 */
export function sliceSubtitlesForClip(
  webVtt: string,
  startSeconds: number,
  endSeconds: number,
): string {
  const cues = documentCues(parseSubtitleDocument(webVtt))
    .filter(
      (cue) => cue.endSeconds > startSeconds && cue.startSeconds < endSeconds,
    )
    .sort((a, b) => a.startSeconds - b.startSeconds);
  const events: string[] = [];
  for (const cue of cues) {
    const from = Math.round(
      (Math.max(cue.startSeconds, startSeconds) - startSeconds) * 100,
    );
    const to = Math.round(
      (Math.min(cue.endSeconds, endSeconds) - startSeconds) * 100,
    );
    const text = cue.text.map(assLine).join("\\N");
    if (!text.trim() || to <= from) continue;
    const fields = `${assTime(from)},${assTime(to)},Default,,0,0,0,,`;
    events.push(
      `Dialogue: 0,${fields}${SHADOW}${text}`,
      `Dialogue: 1,${fields}${LETTERING}${text}`,
    );
  }
  return events.length ? `${ASS_HEADER}\n${events.join("\n")}\n` : "";
}

/** How far through the clip FFmpeg is, from one `-progress` block. */
export function progressFromOutput(
  chunk: string,
  durationSeconds: number,
): number | null {
  let latest: number | null = null;
  for (const match of chunk.matchAll(/out_time_us=(\d+)/g)) {
    latest = Number(match[1]) / 1_000_000;
  }
  if (latest === null || durationSeconds <= 0) return null;
  return Math.min(1, Math.max(0, latest / durationSeconds));
}

export interface RunFfmpegOptions {
  /** Names the job in errors, which must never carry a media path. */
  label: string;
  cwd?: string;
  timeoutMs: number;
  onStdout?: (chunk: string) => void;
  signal?: AbortSignal;
}

/**
 * Runs FFmpeg to completion below normal priority, so a clip never costs a
 * viewer a frame. Stderr is drained and dropped: it can contain media paths.
 */
export function runFfmpeg(
  ffmpegPath: string,
  args: readonly string[],
  options: RunFfmpegOptions,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath, [...args], {
      windowsHide: true,
      ...(options.cwd ? { cwd: options.cwd } : {}),
    });
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    const abort = () => {
      child.kill();
      finish(new Error(`${options.label} was stopped.`));
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error(`${options.label} timed out.`));
    }, options.timeoutMs);
    timeout.unref();
    if (options.signal?.aborted) {
      abort();
      return;
    }
    options.signal?.addEventListener("abort", abort, { once: true });

    if (child.pid !== undefined) {
      try {
        setPriority(child.pid, osConstants.priority.PRIORITY_BELOW_NORMAL);
      } catch {
        // Not permitted everywhere; the thread cap still holds.
      }
    }
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => options.onStdout?.(chunk));
    child.stderr.resume();
    child.once("error", () =>
      finish(new Error(`${options.label} could not be started.`)),
    );
    child.once("close", (code) => {
      if (code !== 0) finish(new Error(`${options.label} failed.`));
      else finish();
    });
  });
}
