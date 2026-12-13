import { describe, expect, it } from "vitest";
import { hevcCodecStringFromInit } from "./fragments";

const box = (type: string, ...children: Buffer[]) => {
  const body = Buffer.concat(children);
  const header = Buffer.alloc(8);
  header.writeUInt32BE(8 + body.length, 0);
  header.write(type, 4, "latin1");
  return Buffer.concat([header, body]);
};

/** An init segment as FFmpeg's fMP4 muxer lays one out, down to the sample entry. */
function initWith(format: string, config: Buffer) {
  const visualHeader = Buffer.alloc(78);
  visualHeader.writeUInt16BE(1920, 24);
  visualHeader.writeUInt16BE(816, 26);
  const entry = box(
    format,
    visualHeader,
    box(format === "avc1" ? "avcC" : "hvcC", config),
  );
  const stsd = box("stsd", Buffer.from([0, 0, 0, 0, 0, 0, 0, 1]), entry);
  return Buffer.concat([
    box("ftyp", Buffer.from("iso6", "latin1")),
    box("moov", box("trak", box("mdia", box("minf", box("stbl", stsd))))),
  ]);
}

function hvcC({
  profileByte,
  compatibility,
  constraints,
  level,
}: {
  profileByte: number;
  compatibility: number;
  constraints: number[];
  level: number;
}) {
  const config = Buffer.alloc(23);
  config[0] = 1;
  config[1] = profileByte;
  config.writeUInt32BE(compatibility, 2);
  Buffer.from(constraints).copy(config, 6);
  config[12] = level;
  return config;
}

describe("hevcCodecStringFromInit", () => {
  /**
   * Scarface's 720p rung, encoded on the Mac: FFmpeg wrote
   * `hvc1.2.4.L93.B01`, which Chromium refuses. The bytes say B0.
   */
  it("reads a Main 10 rendition as the bytes describe it, not as old FFmpeg prints it", () => {
    const init = initWith(
      "hvc1",
      hvcC({
        profileByte: 0x02,
        compatibility: 0x20000000,
        constraints: [0xb0, 0, 0, 0, 0, 0],
        level: 93,
      }),
    );
    expect(hevcCodecStringFromInit(init)).toBe("hvc1.2.4.L93.B0");
  });

  it("reverses the compatibility flags and keeps inner zero constraint bytes", () => {
    const init = initWith(
      "hev1",
      hvcC({
        // High tier, Main profile.
        profileByte: 0x21,
        compatibility: 0x60000000,
        constraints: [0x90, 0, 0x01, 0, 0, 0],
        level: 153,
      }),
    );
    expect(hevcCodecStringFromInit(init)).toBe("hev1.1.6.H153.90.0.1");
  });

  it("answers nothing for a rendition that is not HEVC", () => {
    expect(
      hevcCodecStringFromInit(initWith("avc1", Buffer.alloc(8))),
    ).toBeNull();
  });
});
