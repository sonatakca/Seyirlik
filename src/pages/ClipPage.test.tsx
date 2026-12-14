import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownApiClient } from "../api/ownApi/client";
import { LanguageProvider } from "../i18n/LanguageContext";
import { isAdministrator, isAuthenticated } from "../lib/authStorage";
import { getShareCardImage } from "../lib/mediaApi";
import ClipPage from "./ClipPage";

vi.mock("../lib/authStorage", () => ({
  isAuthenticated: vi.fn(),
  isAdministrator: vi.fn(),
}));
vi.mock("../components/NavbarWordmark", () => ({ NavbarWordmark: () => null }));
vi.mock("../components/player/PlayerControls", () => ({ formatTime: String }));
vi.mock("../lib/mediaApi", () => ({ getShareCardImage: vi.fn() }));

const clip = {
  id: "scene",
  title: { itemId: "film", name: "Film" },
  caption: "Scene",
  status: "ready",
  sharedBy: "Maker",
  createdAt: "2026-12-14",
  startMs: 0,
  endMs: 5000,
  durationMs: 5000,
  video: { path: "/movie.mp4", downloadPath: "/download" },
};

function viewer(role: "guest" | "viewer" | "maker" | "admin") {
  vi.mocked(isAuthenticated).mockReturnValue(role !== "guest");
  vi.mocked(isAdministrator).mockReturnValue(role === "admin");
  vi.mocked(getShareCardImage).mockResolvedValue({
    src: "/cover.jpg",
    width: 200,
    height: 300,
  });
  const request = vi
    .spyOn(ownApiClient, "request")
    .mockImplementation(async (path, options) => {
      if (path === "/clips/scene" && role !== "maker")
        throw new Error("Not the maker");
      if (options?.method === "DELETE") return;
      return {
        ...clip,
        isMine: role === "maker",
        canEditClip: role === "maker",
        visibility: "public",
      };
    });
  render(
    <LanguageProvider>
      <MemoryRouter
        initialEntries={[
          {
            pathname: "/clip/scene",
            state: { clipScope: role === "admin" ? "all" : "mine" },
          },
        ]}
      >
        <Routes>
          <Route path="/clip/:clipId" element={<ClipPage />} />
          <Route path="/clips" element={<p>Library</p>} />
        </Routes>
      </MemoryRouter>
    </LanguageProvider>,
  );
  return request;
}

afterEach(() => vi.restoreAllMocks());

describe("shared clip viewer", () => {
  it.each(["guest", "viewer"] as const)(
    "shows artwork without granting deletion to a %s",
    async (role) => {
      viewer(role);
      const cover = await screen.findByRole("presentation");
      expect(cover.getAttribute("src")).toBe("/cover.jpg");
      expect(getShareCardImage).toHaveBeenCalledWith("film");
      expect(screen.queryByText("Klibi sil")).toBeNull();
      expect(screen.queryByText("Tüm klipler")).toBeNull();
      expect(Boolean(screen.queryByText("Kliplerim"))).toBe(role === "viewer");
    },
  );
  it.each([
    ["admin", "/admin/clips/scene", "Tüm klipler", "/clips?scope=all"],
    ["maker", "/clips/scene", "Kliplerim", "/clips"],
  ] as const)(
    "confirms and removes through the %s route",
    async (role, path, label, href) => {
      const request = viewer(role);
      const remove = await screen.findByText("Klibi sil");
      expect(screen.getByText(label).getAttribute("href")).toBe(href);
      vi.spyOn(window, "confirm")
        .mockReturnValueOnce(false)
        .mockReturnValue(true);
      fireEvent.click(remove);
      expect(request).not.toHaveBeenCalledWith(path, { method: "DELETE" });
      fireEvent.click(remove);
      await screen.findByText("Library");
      expect(request).toHaveBeenCalledWith(path, { method: "DELETE" });
    },
  );
  it("keeps the viewer open after a rejected deletion", async () => {
    const request = viewer("admin");
    const remove = await screen.findByText("Klibi sil");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    request.mockRejectedValueOnce(new Error("Forbidden"));
    fireEvent.click(remove);
    await screen.findByRole("alert");
    expect(remove.hasAttribute("disabled")).toBe(false);
    expect(screen.queryByText("Library")).toBeNull();
  });
});
