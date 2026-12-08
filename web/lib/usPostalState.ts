/**
 * The US state of a ZIP code by its three-digit prefix (USPS ZIP3 assignments), for the 50 states and DC. Territories,
 * military post offices and unassigned prefixes have no state here, so a caller rejects such an address instead of
 * guessing one.
 */
const ZIP3_RANGES: ReadonlyArray<readonly [number, number, string]> = [
  [5, 5, "NY"], [10, 27, "MA"], [28, 29, "RI"], [30, 38, "NH"], [39, 49, "ME"], [50, 54, "VT"], [55, 55, "MA"], [56, 59, "VT"],
  [60, 69, "CT"], [70, 89, "NJ"], [100, 149, "NY"], [150, 196, "PA"], [197, 199, "DE"], [200, 200, "DC"], [201, 201, "VA"],
  [202, 205, "DC"], [206, 219, "MD"], [220, 246, "VA"], [247, 268, "WV"], [270, 289, "NC"], [290, 299, "SC"], [300, 319, "GA"],
  [320, 349, "FL"], [350, 369, "AL"], [370, 385, "TN"], [386, 397, "MS"], [398, 399, "GA"], [400, 427, "KY"], [430, 459, "OH"],
  [460, 479, "IN"], [480, 499, "MI"], [500, 528, "IA"], [530, 549, "WI"], [550, 567, "MN"], [569, 569, "DC"], [570, 577, "SD"],
  [580, 588, "ND"], [590, 599, "MT"], [600, 629, "IL"], [630, 658, "MO"], [660, 679, "KS"], [680, 693, "NE"], [700, 714, "LA"],
  [716, 729, "AR"], [730, 732, "OK"], [733, 733, "TX"], [734, 749, "OK"], [750, 799, "TX"], [800, 816, "CO"], [820, 831, "WY"],
  [832, 838, "ID"], [840, 847, "UT"], [850, 865, "AZ"], [870, 884, "NM"], [885, 885, "TX"], [889, 898, "NV"], [900, 961, "CA"],
  [967, 968, "HI"], [970, 979, "OR"], [980, 994, "WA"], [995, 999, "AK"],
];

const STATE_NAMES: ReadonlyMap<string, string> = new Map(Object.entries({
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO", connecticut: "CT", delaware: "DE",
  "district of columbia": "DC", florida: "FL", georgia: "GA", hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA",
  kansas: "KS", kentucky: "KY", louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH", "new jersey": "NJ",
  "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND", ohio: "OH", oklahoma: "OK", oregon: "OR",
  pennsylvania: "PA", "rhode island": "RI", "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT",
  vermont: "VT", virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
}));
const STATE_CODES = new Set(STATE_NAMES.values());

/** The state of a five-digit ZIP or ZIP+4, or null when the value is not one or its prefix has no state. */
export function stateForZip(zip: string): string | null {
  const match = /^(\d{3})\d{2}(?:-\d{4})?$/.exec(zip.trim());
  if (!match?.[1]) return null;
  const prefix = Number(match[1]);
  return ZIP3_RANGES.find(([low, high]) => low <= prefix && prefix <= high)?.[2] ?? null;
}

/** A state's two-letter code from its name ("Iowa"), its code ("IA") or its ISO 3166-2 code ("US-IA"); null when unknown. */
export function stateCodeFor(value: string): string | null {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, " ");
  // A Map, not an object, so a name like "constructor" never reads a prototype property.
  const named = STATE_NAMES.get(normalized);
  if (named) return named;
  const code = normalized.replace(/^us-/, "").toUpperCase();
  return STATE_CODES.has(code) ? code : null;
}
