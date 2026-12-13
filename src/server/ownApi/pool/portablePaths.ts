import path from "node:path";

/**
 * A processing job's paths, as the machine that queued it wrote them.
 *
 * The enqueuer writes `sourcePath` and `titleRoot` as absolute paths under its
 * own media root (`D:\media\...` on the server and on MSI). Another machine in
 * the pool mounts the same library somewhere else (`/Users/…/SeyirlikDrive/media`
 * on the Mac), so those paths name nothing there. `relativePath` is the one
 * portable part.
 */
export interface ProcessingPaths {
  sourcePath: string;
  relativePath: string;
  titleRoot?: string;
}

/** The path flavour a stored absolute path was written in. */
function flavourOf(absolute: string): typeof path.win32 | typeof path.posix {
  return /^[A-Za-z]:[\\/]/.test(absolute) || absolute.startsWith("\\\\")
    ? path.win32
    : path.posix;
}

/**
 * The same paths under this machine's media root.
 *
 * The enqueuer's root is what is left of `sourcePath` once `relativePath` is
 * taken off its end; `titleRoot` is re-rooted by its place under that root.
 * Paths that are already this machine's come back unchanged. A `sourcePath`
 * that does not end in its `relativePath`, or a `titleRoot` outside the
 * enqueuer's root, cannot be placed safely: that is an error, never a guess,
 * because the title root is where the package is published.
 */
export function localProcessingPaths<T extends ProcessingPaths>(
  input: T,
  mediaRoot: string,
): T {
  const parts = input.relativePath.split("/").filter((part) => part !== "");
  if (parts.length === 0 || parts.some((part) => part === "..")) {
    throw new Error(
      `Unusable relative path ${JSON.stringify(input.relativePath)}.`,
    );
  }
  const localRoot = path.resolve(mediaRoot);
  const sourcePath = path.resolve(localRoot, ...parts);
  if (input.sourcePath === sourcePath) return input;

  const remote = flavourOf(input.sourcePath);
  const remoteSource = remote.normalize(input.sourcePath);
  const suffix = remote.join(...parts);
  const caseless = remote === path.win32;
  const fold = (value: string) => (caseless ? value.toLowerCase() : value);
  if (
    !fold(remoteSource).endsWith(fold(remote.sep + suffix)) ||
    remoteSource.length <= suffix.length + 1
  ) {
    throw new Error(
      `${input.sourcePath} does not end in its relative path ${input.relativePath}; ` +
        "refusing to guess where it lives on this machine.",
    );
  }
  const remoteRoot = remoteSource.slice(0, -(suffix.length + 1));

  if (input.titleRoot === undefined) return { ...input, sourcePath };
  const relativeTitle = remote.relative(
    caseless ? remoteRoot.toLowerCase() : remoteRoot,
    caseless
      ? remote.normalize(input.titleRoot).toLowerCase()
      : input.titleRoot,
  );
  if (
    relativeTitle === "" ||
    relativeTitle.startsWith("..") ||
    remote.isAbsolute(relativeTitle)
  ) {
    throw new Error(
      `${input.titleRoot} is not inside the media root ${remoteRoot}; ` +
        "refusing to publish it anywhere on this machine.",
    );
  }
  // Re-cut from the original so the folder names keep their case.
  const titleParts = remote
    .normalize(input.titleRoot)
    .slice(remoteRoot.length + 1)
    .split(remote.sep)
    .filter((part) => part !== "");
  return {
    ...input,
    sourcePath,
    titleRoot: path.resolve(localRoot, ...titleParts),
  };
}
