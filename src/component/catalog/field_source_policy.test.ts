import { describe, expect, it } from "vitest";

import { projectField } from "./field_source_policy.js";

type Entry = {
  imageUrl?: string;
  provider: "apple" | "spotify" | "wikidata";
};

const entries: Entry[] = [
  { imageUrl: "https://sp/img", provider: "spotify" },
  { imageUrl: "https://ap/img", provider: "apple" },
  { provider: "wikidata" }, // no image
];

const image = (e: Entry) => e.imageUrl;

describe("projectField", () => {
  it("returns the fallback when no spec is given", () => {
    expect(projectField({ entries }, image, "fb")).toBe("fb");
  });

  it("{from}: uses the named provider's value", () => {
    expect(
      projectField({ entries, spec: { from: "apple" } }, image, "fb"),
    ).toBe("https://ap/img");
  });

  it("{from}: falls back when the named provider has no value", () => {
    expect(
      projectField({ entries, spec: { from: "wikidata" } }, image, "fb"),
    ).toBe("fb");
  });

  it("{from}: falls back when the named provider is absent", () => {
    expect(
      projectField({ entries, spec: { from: "deezer" } }, image, "fb"),
    ).toBe("fb");
  });

  it("{prefer}: takes the first available, skipping providers without a value", () => {
    expect(
      projectField(
        { entries, spec: { prefer: ["wikidata", "spotify"] } },
        image,
        "fb",
      ),
    ).toBe("https://sp/img");
  });

  it("{prefer}: falls back when none have a value", () => {
    expect(
      projectField(
        { entries, spec: { prefer: ["wikidata", "deezer"] } },
        image,
        "fb",
      ),
    ).toBe("fb");
  });
});
