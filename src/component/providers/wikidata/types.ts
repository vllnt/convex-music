/**
 * Raw Wikidata API shapes — private to the adapter. Wikidata is a no-auth,
 * facts-only provider (an alternative source the field-source policy can prefer
 * over MusicBrainz per field). Claim values are either a referenced entity
 * (`{ id }`) or a time (`{ time }`); only consumed fields are modeled.
 */

export type WikidataSnakValue = {
  id?: string;
  time?: string;
};

export type WikidataClaim = {
  mainsnak?: { datavalue?: { value?: WikidataSnakValue } };
};

export type WikidataEntity = {
  claims?: Record<string, WikidataClaim[]>;
  labels?: { en?: { value: string } };
};

export type WikidataEntitiesResponse = {
  entities?: Record<string, WikidataEntity>;
};

export type WikidataSearchResponse = {
  search?: { id: string; label?: string }[];
};
