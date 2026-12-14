import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import { isPathInsideRoot } from "../../pathSecurity";
import type {
  CatalogueRepository,
  MediaFileRow,
} from "../catalogue/catalogueRepository";
import type {
  PackagedSubtitle,
  RenditionService,
} from "../../renditionService";
import {
  writeLocalPackagePlaylist,
  type LocalPlaylistCopy,
} from "../../../renditions/adaptive/localPlaylist";
import { isHdrTransfer } from "./frameCapture";
import {
  extractSubtitleAsWebVtt,
  packagedSubtitleFor,
  resolveTextSubtitleInput,
} from "./subtitleDelivery";

/**
 * Where a decoder reads a title's picture, sound and subtitles from.
 *
 * The original file while it exists. A fully processed title keeps only its
 * package — the source was removed once Drive held every rendition — and then
 * the picture comes from the package's highest video rendition and the sound
 * from its audio renditions, each opened through its own HLS playlist for the
 * reason `PackagedVideo.playlistPath` gives: the MP4 behind it takes minutes
 * to open on the Drive mount. The top rung is the source's own resolution for
 * anything packaged at full size.
 *
 * Shared by the saved frame and by clips, so the two can never disagree about
 * which picture a title has.
 */

export type MediaInputFile = Pick<
  MediaFileRow,
  "id" | "relativePath" | "sizeBytes" | "mtimeMs" | "missingSince"
>;

export interface PictureInput {
  path: string;
  /** PQ or HLG, which an SDR still or clip must be tone-mapped from. */
  toneMap: boolean;
  /** True when this is the original file, which also carries the sound. */
  isSource: boolean;
  /** Removes any local playlist written for the read. Safe to call twice. */
  release(): Promise<void>;
}

export interface SoundInput {
  path: string;
  /**
   * FFmpeg's stream specifier within `path` alone, without an input number:
   * `2` for the source's third stream, `a:0` for a package's audio playlist.
   */
  streamSpecifier: string;
  /** True when `path` is the picture's own input rather than a second one. */
  sharesPictureInput: boolean;
  release(): Promise<void>;
}

export interface PlaybackMediaInputs {
  /** The absolute source path, or null when it would leave the media root. */
  sourcePathOf(file: MediaInputFile): string | null;
  /** Null when neither the source nor a ready package can be read. */
  openPicture(file: MediaInputFile): Promise<PictureInput | null>;
  /**
   * One audio stream: the one asked for when it exists, else the default.
   * Null when the title has no sound to read.
   */
  openSound(
    file: MediaInputFile,
    picture: PictureInput,
    audioStreamIndex: number | null,
  ): Promise<SoundInput | null>;
  /** The subtitle stream as WebVTT; null when the title has no such stream. */
  loadSubtitleWebVtt(
    file: MediaInputFile,
    streamIndex: number,
  ): Promise<Buffer | null>;
}

export interface PlaybackMediaInputsOptions {
  catalogue: Pick<CatalogueRepository, "listStreams">;
  mediaRoot: string;
  ffmpegPath?: string;
  renditions?: Pick<
    RenditionService,
    "findPackagedVideo" | "findPackagedAudio" | "findPackagedSubtitles"
  >;
}

const noRelease = async () => undefined;

async function localPlaylist(
  playlistPath: string,
): Promise<LocalPlaylistCopy | null> {
  try {
    return await writeLocalPackagePlaylist(playlistPath);
  } catch {
    return null;
  }
}

export function createPlaybackMediaInputs({
  catalogue,
  mediaRoot,
  ffmpegPath,
  renditions,
}: PlaybackMediaInputsOptions): PlaybackMediaInputs {
  const resolvedMediaRoot = path.resolve(mediaRoot);

  const sourcePathOf = (file: MediaInputFile): string | null => {
    const absolutePath = path.resolve(
      resolvedMediaRoot,
      ...file.relativePath.split("/"),
    );
    return isPathInsideRoot(resolvedMediaRoot, absolutePath)
      ? absolutePath
      : null;
  };

  const resolvedMedia = (file: MediaInputFile, absolutePath: string) => ({
    mediaId: file.id,
    filePath: absolutePath,
    size: Number(file.sizeBytes),
    mtimeMs: Number(file.mtimeMs),
  });

  const sourcePresent = (absolutePath: string) =>
    stat(absolutePath).then(
      (stats) => stats.isFile(),
      () => false,
    );

  async function packagedSubtitlesOf(
    file: MediaInputFile,
    absolutePath: string,
  ): Promise<PackagedSubtitle[]> {
    if (!renditions?.findPackagedSubtitles) return [];
    return renditions
      .findPackagedSubtitles(resolvedMedia(file, absolutePath))
      .catch(() => []);
  }

  return {
    sourcePathOf,

    async openPicture(file) {
      if (file.missingSince !== null) return null;
      const absolutePath = sourcePathOf(file);
      if (!absolutePath) return null;

      if (await sourcePresent(absolutePath)) {
        const streams = await catalogue.listStreams(file.id);
        return {
          path: absolutePath,
          toneMap: streams.some(
            (stream) =>
              stream.kind === "video" && isHdrTransfer(stream.colorTransfer),
          ),
          isSource: true,
          release: noRelease,
        };
      }

      const packaged = renditions?.findPackagedVideo
        ? await renditions
            .findPackagedVideo(resolvedMedia(file, absolutePath))
            .catch(() => null)
        : null;
      if (!packaged) return null;
      const copy = await localPlaylist(packaged.playlistPath);
      if (!copy) return null;
      return {
        path: copy.path,
        toneMap: isHdrTransfer(packaged.colorTransfer),
        isSource: false,
        release: copy.remove,
      };
    },

    async openSound(file, picture, audioStreamIndex) {
      if (picture.isSource) {
        const audio = (await catalogue.listStreams(file.id)).filter(
          (stream) => stream.kind === "audio" && !stream.isExternal,
        );
        const chosen =
          (audioStreamIndex === null
            ? undefined
            : audio.find(
                (stream) => stream.streamIndex === audioStreamIndex,
              )) ??
          audio.find((stream) => stream.isDefault) ??
          audio[0];
        if (!chosen) return null;
        return {
          path: picture.path,
          streamSpecifier: String(chosen.streamIndex),
          sharesPictureInput: true,
          release: noRelease,
        };
      }

      const absolutePath = sourcePathOf(file);
      if (!absolutePath || !renditions?.findPackagedAudio) return null;
      const packaged = await renditions
        .findPackagedAudio(
          resolvedMedia(file, absolutePath),
          audioStreamIndex ?? undefined,
        )
        .catch(() => null);
      if (!packaged) return null;
      const copy = await localPlaylist(packaged.playlistPath);
      if (!copy) return null;
      return {
        path: copy.path,
        streamSpecifier: "a:0",
        sharesPictureInput: false,
        release: copy.remove,
      };
    },

    async loadSubtitleWebVtt(file, streamIndex) {
      const absolutePath = sourcePathOf(file);
      if (!absolutePath) return null;
      const streams = await catalogue.listStreams(file.id);
      const packaged = packagedSubtitleFor(
        streams,
        await packagedSubtitlesOf(file, absolutePath),
        streamIndex,
      );
      if (packaged) return readFile(packaged.path);
      const input = resolveTextSubtitleInput(
        file,
        streams,
        streamIndex,
        resolvedMediaRoot,
      );
      if (!input) return null;
      return extractSubtitleAsWebVtt(
        input.inputPath,
        input.inputStreamIndex,
        ffmpegPath,
      );
    },
  };
}
