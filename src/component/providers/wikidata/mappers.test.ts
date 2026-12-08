import { describe, expect, it } from "vitest";

import { mapWikidataArtist } from "./mappers.js";
import type { WikidataSnakValue } from "./types.js";

const claim = (value: WikidataSnakValue) => [
  { mainsnak: { datavalue: { value } } },
];

describe("mapWikidataArtist", () => {
  it("maps a solo female with debut year", () => {
    expect(
      mapWikidataArtist({
        claims: {
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Wikidata property or entity id
          P21: claim({ id: "Q6581072" }),
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Wikidata property or entity id
          P31: claim({ id: "Q5" }),
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Wikidata property or entity id
          P571: claim({ time: "+1981-09-04T00:00:00Z" }),
        },
        labels: { en: { value: "Beyoncé" } },
      }),
    ).toEqual({
      debutYear: 1981,
      gender: "Female",
      genres: [],
      members: "solo",
      name: "Beyoncé",
    });
  });

  it("maps a group (P31 band) with male unknown-mapped gender omitted", () => {
    expect(
      mapWikidataArtist({
        claims: {
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Wikidata property or entity id
          P21: claim({ id: "Q999999" }),
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Wikidata property or entity id
          P31: claim({ id: "Q215380" }),
        },
        labels: { en: { value: "Daft Punk" } },
      }),
    ).toStrictEqual({ genres: [], members: "group", name: "Daft Punk" });
  });

  it("omits everything when claims/label are absent", () => {
    expect(mapWikidataArtist({})).toStrictEqual({ genres: [], name: "" });
  });

  it("ignores claims with no datavalue + unparsable dates", () => {
    expect(
      mapWikidataArtist({
        claims: {
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Wikidata property or entity id
          P31: [{ mainsnak: {} }],
          // eslint-disable-next-line @typescript-eslint/naming-convention -- Wikidata property or entity id
          P571: claim({ time: "unknown" }),
        },
        labels: { en: { value: "X" } },
      }),
    ).toStrictEqual({ genres: [], name: "X" });
  });
});
