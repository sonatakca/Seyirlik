// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  CLIP_SUBTITLE_FILE,
  buildClipEncodeArgs,
  progressFromOutput,
  sliceSubtitlesForClip,
  type ClipEncodePlan,
} from "./clipEncoding";

function plan(overrides: Partial<ClipEncodePlan> = {}): ClipEncodePlan {
  return {
    picturePath: "/media/Film.mkv",
    toneMap: false,
    sound: {
      path: "/media/Film.mkv",
      streamSpecifier: "2",
      sharesPictureInput: true,
    },
    startSeconds: 3723.5,
    durationSeconds: 45.25,
    burnSubtitles: false,
    outputPath: "/clips/.work-x/clip.mp4",
    ...overrides,
  };
}

function valueAfter(
  args: string[],
  flag: string,
  from = 0,
): string | undefined {
  const index = args.indexOf(flag, from);
  return index < 0 ? undefined : args[index + 1];
}

describe("the clip encode", () => {
  it("seeks the input before opening it and cuts the clip's length", () => {
    const args = buildClipEncodeArgs(plan());
    expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
    expect(valueAfter(args, "-ss")).toBe("3723.500");
    expect(valueAfter(args, "-t")).toBe("45.250");
    expect(args.indexOf("-t")).toBeGreaterThan(args.indexOf("-i"));
  });

  it("takes the chosen audio stream from the source itself", () => {
    const args = buildClipEncodeArgs(plan());
    expect(args.filter((arg) => arg === "-i")).toHaveLength(1);
    expect(args).toContain("0:2");
    expect(valueAfter(args, "-c:a")).toBe("aac");
    expect(valueAfter(args, "-ac")).toBe("2");
  });

  it("opens a package's audio as a second input, seeked the same", () => {
    const args = buildClipEncodeArgs(
      plan({
        picturePath: "/tmp/video.m3u8",
        sound: {
          path: "/tmp/audio.m3u8",
          streamSpecifier: "a:0",
          sharesPictureInput: false,
        },
      }),
    );
    const second = args.indexOf("-i", args.indexOf("-i") + 1);
    expect(args[second + 1]).toBe("/tmp/audio.m3u8");
    expect(args[second - 1]).toBe("3723.500");
    expect(args).toContain("1:a:0");
  });

  it("writes a silent clip for a title with no sound", () => {
    const args = buildClipEncodeArgs(plan({ sound: null }));
    expect(args).not.toContain("-c:a");
    expect(args.filter((arg) => arg === "-map")).toHaveLength(1);
  });

  it("tone-maps HDR only, and burns subtitles only when asked", () => {
    const sdr = valueAfter(buildClipEncodeArgs(plan()), "-vf")!;
    expect(sdr).not.toContain("tonemap");
    expect(sdr).not.toContain("subtitles=");
    expect(sdr.endsWith("format=yuv420p")).toBe(true);

    const hdr = valueAfter(
      buildClipEncodeArgs(plan({ toneMap: true, burnSubtitles: true })),
      "-vf",
    )!;
    expect(hdr).toContain("tonemap=tonemap=mobius");
    // Scaled down before the expensive tone mapping, subtitles drawn after it.
    expect(hdr.indexOf("min(1920,iw)")).toBeLessThan(hdr.indexOf("tonemap"));
    expect(hdr.indexOf("tonemap")).toBeLessThan(hdr.indexOf("subtitles="));
    // A relative name: no Windows path ever needs filter escaping.
    expect(hdr).toContain(`subtitles=filename=${CLIP_SUBTITLE_FILE}:`);
  });

  it("makes an MP4 a phone can start before it has downloaded", () => {
    const args = buildClipEncodeArgs(plan());
    expect(valueAfter(args, "-c:v")).toBe("libx264");
    expect(valueAfter(args, "-movflags")).toBe("+faststart");
    expect(args.at(-1)).toBe("/clips/.work-x/clip.mp4");
    // Nothing of the source's own metadata or chapters rides along.
    expect(valueAfter(args, "-map_metadata")).toBe("-1");
  });
});

describe("the clip's subtitles", () => {
  const vtt = [
    "WEBVTT",
    "",
    "1",
    "00:59:58.000 --> 01:00:01.500",
    "<v Tony>Already talking</v>",
    "",
    "2",
    "01:00:05.000 --> 01:00:07.000",
    "In the middle",
    "second line",
    "",
    "3",
    "01:00:29.000 --> 01:00:33.000",
    "Runs past the end",
    "",
    "4",
    "01:00:40.000 --> 01:00:42.000",
    "After the clip",
  ].join("\n");

  it("keeps what is said during the clip, on the clip's clock", () => {
    expect(sliceSubtitlesForClip(vtt, 3600, 3630)).toBe(
      [
        "1",
        "00:00:00,000 --> 00:00:01,500",
        "Already talking",
        "",
        "2",
        "00:00:05,000 --> 00:00:07,000",
        "In the middle",
        "second line",
        "",
        "3",
        "00:00:29,000 --> 00:00:30,000",
        "Runs past the end",
      ].join("\n"),
    );
  });

  it("is empty when nothing is said", () => {
    expect(sliceSubtitlesForClip(vtt, 10, 40)).toBe("");
  });
});

describe("encode progress", () => {
  it("reads the latest time encoded from a progress block", () => {
    const block =
      "frame=10\nout_time_us=5000000\nprogress=continue\nout_time_us=15000000\n";
    expect(progressFromOutput(block, 30)).toBe(0.5);
    expect(progressFromOutput("out_time_us=99000000", 30)).toBe(1);
    expect(progressFromOutput("progress=continue", 30)).toBeNull();
  });
});
