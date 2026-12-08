import { expect, test } from "vitest";

import { AppleProvider } from "./apple/impl.js";
import { DeezerProvider } from "./deezer/impl.js";
import type { FetchDeps } from "./fetch.js";
import { MusicBrainzProvider } from "./musicbrainz/impl.js";
import { SpotifyProvider } from "./spotify/impl.js";
import type { MusicProvider } from "./types.js";
import { WikidataProvider } from "./wikidata/impl.js";

/** A fake `fetch` that records every URL and answers each call with `body`. */
function recorder(body: unknown): { deps: FetchDeps; urls: string[] } {
  const urls: string[] = [];
  const deps: FetchDeps = {
    fetch: (url) => {
      urls.push(url);
      return Promise.resolve(Response.json(body));
    },
    random: () => 0,
    sleep: () => Promise.resolve(),
  };
  return { deps, urls };
}

const token = (): Promise<string> => Promise.resolve("tok");

type WireCase = {
  body: unknown;
  call: (provider: MusicProvider) => Promise<unknown>;
  make: (deps: FetchDeps) => MusicProvider;
  url: string;
};

const searchArtist = (provider: MusicProvider): Promise<unknown> =>
  provider.search("daft punk", "artist");

const cases: [string, WireCase][] = [
  [
    "spotify search",
    {
      body: { artists: { items: [] } },
      call: searchArtist,
      make: (deps) => new SpotifyProvider(token, undefined, deps),
      url: "https://api.spotify.com/v1/search?q=daft+punk&type=artist&limit=10&market=US",
    },
  ],
  [
    "spotify artist albums",
    {
      body: { items: [], next: null },
      call: (provider) => provider.getArtistAlbums("a1"),
      make: (deps) => new SpotifyProvider(token, undefined, deps),
      url: "https://api.spotify.com/v1/artists/a1/albums?market=US&limit=50&include_groups=album%2Csingle",
    },
  ],
  [
    "deezer search",
    {
      body: { data: [] },
      call: searchArtist,
      make: (deps) => new DeezerProvider(undefined, deps),
      url: "https://api.deezer.com/search/artist?q=daft+punk&limit=10",
    },
  ],
  [
    "apple search",
    {
      body: { results: {} },
      call: searchArtist,
      make: (deps) => new AppleProvider(token, undefined, deps),
      url: "https://api.music.apple.com/v1/catalog/us/search?term=daft+punk&types=artists&limit=10",
    },
  ],
  [
    "musicbrainz search",
    {
      body: { artists: [] },
      call: searchArtist,
      make: (deps) => new MusicBrainzProvider(undefined, deps),
      url: "https://musicbrainz.org/ws/2/artist?fmt=json&query=daft+punk&limit=10",
    },
  ],
  [
    "wikidata search",
    {
      body: { search: [] },
      call: searchArtist,
      make: (deps) => new WikidataProvider(undefined, deps),
      url: "https://www.wikidata.org/w/api.php?format=json&action=wbsearchentities&search=daft+punk&language=en&type=item&limit=10",
    },
  ],
  [
    "wikidata entity",
    {
      body: { entities: { a1: {} } },
      call: (provider) => provider.getArtist("a1"),
      make: (deps) => new WikidataProvider(undefined, deps),
      url: "https://www.wikidata.org/w/api.php?format=json&action=wbgetentities&ids=a1&props=labels%7Cclaims&languages=en",
    },
  ],
];

test.each(cases)("%s keeps the query parameter order", async (_name, wire) => {
  const { deps, urls } = recorder(wire.body);
  await wire.call(wire.make(deps));
  expect(urls).toEqual([wire.url]);
});
