import { describe, expect, it } from "vitest";

import type { NormalizedArtist, NormalizedTrack } from "../../client/types.js";

import {
  type ArtistMergeState,
  mergeArtist,
  mergeTrack,
  type TrackMergeState,
} from "./merge.js";

const artist = (over: Partial<NormalizedArtist> = {}): NormalizedArtist => ({
  genres: [],
  name: "Daft Punk",
  ...over,
});

const track = (over: Partial<NormalizedTrack> = {}): NormalizedTrack => ({
  artists: [],
  genres: [],
  title: "One More Time",
  ...over,
});

describe("mergeArtist", () => {
  it("creates fresh state from one provider", () => {
    const merged = mergeArtist(
      null,
      { provider: "spotify", providerId: "a1" },
      {
        country: "FR",
        debutYear: 1993,
        gender: "male",
        genres: ["house"],
        imageUrl: "https://img",
        members: "group",
        name: "Daft Punk",
        popularity: 80,
        url: "https://sp",
      },
    );
    expect(merged).toEqual<ArtistMergeState>({
      country: "FR",
      debutYear: 1993,
      gender: "male",
      genres: ["house"],
      imageUrl: "https://img",
      members: "group",
      popularity: 80,
      providers: [
        {
          genres: ["house"],
          imageUrl: "https://img",
          popularity: 80,
          provider: "spotify",
          providerId: "a1",
          url: "https://sp",
        },
      ],
    });
  });

  it("unions genres, takes max popularity, appends a new provider", () => {
    const existing: ArtistMergeState = {
      country: "FR",
      genres: ["house"],
      imageUrl: "https://sp-img",
      popularity: 70,
      providers: [{ popularity: 70, provider: "spotify", providerId: "a1" }],
    };
    const merged = mergeArtist(
      existing,
      { provider: "apple", providerId: "a9" },
      artist({
        genres: ["electronic"],
        imageUrl: "https://ap-img",
        popularity: 90,
      }),
    );
    expect(merged.genres).toEqual(["house", "electronic"]);
    expect(merged.popularity).toBe(90);
    expect(merged.imageUrl).toBe("https://ap-img");
    expect(merged.country).toBe("FR"); // preserved from base
    expect(merged.providers).toHaveLength(2);
  });

  it("replaces the same provider's entry rather than duplicating", () => {
    const existing: ArtistMergeState = {
      genres: [],
      providers: [{ popularity: 50, provider: "spotify", providerId: "old" }],
    };
    const merged = mergeArtist(
      existing,
      { provider: "spotify", providerId: "new" },
      artist({ popularity: 60 }),
    );
    expect(merged.providers).toEqual([
      {
        genres: [],
        imageUrl: undefined,
        popularity: 60,
        provider: "spotify",
        providerId: "new",
        url: undefined,
      },
    ]);
  });

  it("keeps existing facts when the incoming provider omits them", () => {
    const existing: ArtistMergeState = {
      country: "FR",
      debutYear: 1993,
      gender: "male",
      genres: [],
      imageUrl: "https://keep",
      members: "group",
      popularity: 65,
      providers: [{ provider: "spotify", providerId: "a1" }],
    };
    const merged = mergeArtist(
      existing,
      { provider: "apple", providerId: "a2" },
      artist(),
    );
    expect(merged.popularity).toBe(65); // incoming undefined -> base
    expect(merged.imageUrl).toBe("https://keep");
    expect(merged.country).toBe("FR");
    expect(merged.gender).toBe("male");
    expect(merged.debutYear).toBe(1993);
    expect(merged.members).toBe("group");
  });
});

describe("mergeTrack", () => {
  it("creates fresh state from one provider", () => {
    const merged = mergeTrack(
      null,
      { provider: "spotify", providerId: "t1" },
      {
        artists: [],
        coverUrl: "https://cov",
        durationMs: 320_000,
        genres: ["house"],
        popularity: 85,
        previewUrl: "https://prev",
        title: "One More Time",
        url: "https://sp",
      },
    );
    expect(merged).toEqual<TrackMergeState>({
      durationMs: 320_000,
      genres: ["house"],
      popularity: 85,
      providers: [
        {
          coverUrl: "https://cov",
          previewUrl: "https://prev",
          provider: "spotify",
          providerId: "t1",
          url: "https://sp",
        },
      ],
    });
  });

  it("appends a second provider + keeps the longer duration", () => {
    const existing: TrackMergeState = {
      durationMs: 320_000,
      genres: ["house"],
      popularity: 80,
      providers: [{ provider: "spotify", providerId: "t1" }],
    };
    const merged = mergeTrack(
      existing,
      { provider: "apple", providerId: "t9" },
      track({ durationMs: 100 }),
    );
    expect(merged.durationMs).toBe(320_000); // max(320000, 100)
    expect(merged.genres).toEqual(["house"]);
    expect(merged.popularity).toBe(80);
    expect(merged.providers).toHaveLength(2);
  });

  it("adopts the incoming duration when base has none", () => {
    const existing: TrackMergeState = {
      genres: [],
      providers: [{ provider: "spotify", providerId: "t1" }],
    };
    const merged = mergeTrack(
      existing,
      { provider: "apple", providerId: "t2" },
      track({ durationMs: 200 }),
    );
    expect(merged.durationMs).toBe(200);
  });

  it("unions genres + takes max popularity across providers", () => {
    const existing: TrackMergeState = {
      durationMs: 320_000,
      genres: ["house"],
      popularity: 70,
      providers: [{ provider: "spotify", providerId: "t1" }],
    };
    const merged = mergeTrack(
      existing,
      { provider: "apple", providerId: "t9" },
      track({ genres: ["electronic"], popularity: 90 }),
    );
    expect(merged.genres).toEqual(["house", "electronic"]);
    expect(merged.popularity).toBe(90);
  });
});
