export type RayWhiteListingRef =
  | { kind: "sourceId"; value: string }
  | { kind: "id"; value: string };

/** Numeric office ids hidden in CDN filenames like …-H3612443-…. */
export function extractRayWhiteNumericId(
  ...values: Array<string | null | undefined>
): string | null {
  for (const raw of values) {
    if (!raw) continue;
    const fromUrl = extractRayWhiteListingRef(raw);
    if (fromUrl?.kind === "id") return fromUrl.value;
    const fromAsset = raw.match(/-H(\d{6,})(?:-|\.|_)/i);
    if (fromAsset) return fromAsset[1];
  }
  return null;
}

export function rayWhiteListingApiUrls(numericId: string): string[] {
  const q = `id:${encodeURIComponent(numericId)}`;
  return [
    `https://rwmairangibay.co.nz/api/proxy/v1/listings?q=${q}`,
    `https://www.rwmairangibay.co.nz/api/proxy/v1/listings?q=${q}`,
  ];
}

/** Prefer a URL that includes the numeric office id so later refreshes skip MRG-only API queries. */
export function rayWhiteCanonicalSourceUrl(
  pasted: string,
  listing?: { id?: number | null }
): string {
  if (extractRayWhiteNumericId(pasted)) return pasted;
  if (listing?.id) {
    return `https://rwmairangibay.co.nz/properties/house/${listing.id}`;
  }
  return pasted;
}

/** MRG35427, L10279669, or numeric office ids like …/house/3565030. */
export function extractRayWhiteListingRef(url: string): RayWhiteListingRef | null {
  try {
    const segments = new URL(url).pathname.split("/").filter(Boolean);

    for (let i = segments.length - 1; i >= 0; i--) {
      const segment = segments[i];
      if (/^[A-Z]+\d+$/i.test(segment)) {
        return { kind: "sourceId", value: segment.toUpperCase() };
      }
    }

    for (let i = segments.length - 1; i >= 0; i--) {
      const segment = segments[i];
      const prev = segments[i - 1]?.toLowerCase();
      if (/^\d{5,}$/.test(segment)) {
        if (
          !prev ||
          /^(house|unit|apartment|townhouse|section|land|property|listing)$/.test(
            prev
          )
        ) {
          return { kind: "id", value: segment };
        }
      }
    }

    const last = segments[segments.length - 1];
    if (last && /^\d{5,}$/.test(last)) {
      return { kind: "id", value: last };
    }
  } catch {
    /* invalid URL */
  }
  return null;
}

/** @deprecated Use extractRayWhiteListingRef */
export function extractRayWhiteSourceId(url: string): string | null {
  const ref = extractRayWhiteListingRef(url);
  return ref?.kind === "sourceId" ? ref.value : null;
}
