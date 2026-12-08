import { describe, expect, it } from "vitest";

import { mapMusicBrainzArtist } from "./mappers.js";
import type { MusicBrainzArtist } from "./types.js";

describe("mapMusicBrainzArtist", () => {
  it("maps full facts (group, country, gender, debut, tags)", () => {
    const raw: MusicBrainzArtist = {
      country: "FR",
      gender: null,
      id: "mb1",
      "life-span": { begin: "1993-05-01" },
      name: "Daft Punk",
      tags: [{ count: 5, name: "french house" }, { name: "electronic" }],
      type: "Group",
    };
    expect(mapMusicBrainzArtist(raw)).toEqual({
      country: "FR",
      debutYear: 1993,
      gender: undefined,
      genres: ["french house", "electronic"],
      members: "group",
      name: "Daft Punk",
    });
  });

  it("maps a solo person with gender + year-only debut", () => {
    expect(
      mapMusicBrainzArtist({
        country: "US",
        gender: "Female",
        id: "mb2",
        "life-span": { begin: "1981" },
        name: "Beyoncé",
        type: "Person",
      }),
    ).toEqual({
      country: "US",
      debutYear: 1981,
      gender: "Female",
      genres: [],
      members: "solo",
      name: "Beyoncé",
    });
  });

  it("omits unknown facts (no type, no country, no begin)", () => {
    expect(
      mapMusicBrainzArtist({ id: "mb3", name: "Mystery", type: "Orchestra" }),
    ).toEqual({
      country: undefined,
      debutYear: undefined,
      gender: undefined,
      genres: [],
      members: undefined,
      name: "Mystery",
    });
  });

  it("treats a null/blank begin as no debut year", () => {
    expect(
      mapMusicBrainzArtist({
        id: "mb4",
        "life-span": { begin: null },
        name: "X",
      }).debutYear,
    ).toBeUndefined();
    expect(
      mapMusicBrainzArtist({
        id: "mb5",
        "life-span": { begin: "unknown" },
        name: "Y",
      }).debutYear,
    ).toBeUndefined();
  });
});
