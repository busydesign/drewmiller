import { decodeHtmlEntities } from "@/lib/listing-import/decode-html";
import {
  openHomesToIso,
  parseRayWhiteInspections,
  parseRayWhiteSaleEvent,
  type RayWhiteAuction,
  type RayWhiteInspection,
} from "@/lib/listing-import/parse-inspections";
import { normalizeRayWhiteAgents } from "@/lib/listing-import/raywhite-agents";
import { isRayWhiteListingSold } from "@/lib/listing-import/raywhite-sold";
import type { ListingImportPreview } from "@/lib/listing-import/types";
import type { RayWhiteListingRef } from "@/lib/listing-import/raywhite-source-id";

export const RAYWHITE_API_HOSTS = [
  "https://rwmairangibay.co.nz/api/proxy/v1",
  "https://www.rwmairangibay.co.nz/api/proxy/v1",
] as const;

const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const FETCH_HEADERS = {
  "User-Agent": USER_AGENT,
  Accept: "application/json",
  "Accept-Language": "en-NZ,en;q=0.9",
  Referer: "https://rwmairangibay.co.nz/",
  Origin: "https://rwmairangibay.co.nz",
};

type ApiAddress = {
  unitNumber?: string;
  streetNumber?: string;
  streetName?: string;
  streetType?: string;
  suburb?: string;
  region?: string;
  state?: string;
  formatted?: string;
  location?: { lat?: number; lon?: number };
};

type ApiListing = {
  id?: number;
  sourceId?: string;
  title?: string;
  description?: string;
  displayPrice?: string;
  bedrooms?: number;
  bathrooms?: number;
  carSpaces?: number;
  status?: string;
  statusCode?: string;
  listingState?: string;
  typeCode?: string;
  underOffer?: boolean;
  address?: ApiAddress;
  images?: Array<{ url?: string }>;
  measurements?: Array<{ code?: string; name?: string; value?: number }>;
  categories?: Array<{ category?: string }>;
  agents?: Array<{ fullName?: string; memberId?: number }>;
  links?: Array<{ url?: string; code?: string }>;
  inspections?: RayWhiteInspection[];
  auction?: RayWhiteAuction | null;
  setSaleDate?: string | null;
};

function cleanText(s: string) {
  return decodeHtmlEntities(s).replace(/\s+/g, " ").trim();
}

function stripTags(html: string) {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/p>/gi, "\n\n")
      .replace(/<li[^>]*>/gi, "• ")
      .replace(/<\/li>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function titleCase(value?: string | null) {
  if (!value) return "";
  return value.replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatArea(value: number, hint: string): string {
  if (/land/i.test(hint) && value >= 10000) {
    const ha = value / 10000;
    return `${Number.isInteger(ha) ? ha : ha.toFixed(2)} ha`;
  }
  return `${value} m2`;
}

function formatAddress(address?: ApiAddress): string {
  if (!address) return "";

  const streetFromFormatted = address.formatted
    ?.split("\n")
    .map((line) => line.trim())
    .find(Boolean);

  const street =
    streetFromFormatted ||
    [
      address.unitNumber && address.streetNumber
        ? `${address.unitNumber}/${address.streetNumber}`
        : address.streetNumber,
      address.streetName,
      address.streetType,
    ]
      .filter(Boolean)
      .join(" ");

  const locality = [
    titleCase(address.suburb),
    titleCase(address.region || address.state),
  ]
    .filter(Boolean)
    .join(", ");

  return [street, locality].filter(Boolean).join(", ");
}

function measurement(
  rows: ApiListing["measurements"],
  code: string
): string | null {
  const row = rows?.find((r) => r.code === code && r.value != null);
  if (!row?.value) return null;
  return formatArea(row.value, row.name || code);
}

export function listingToPreview(
  listing: ApiListing,
  sourceUrl: string
): ListingImportPreview {
  const propertyAddress =
    formatAddress(listing.address) ||
    cleanText(listing.title || "") ||
    "Ray White listing";
  const headline = cleanText(listing.title || "");
  const bodyHtml = (listing.description || "").trim();
  const bodyMarkdown = stripTags(bodyHtml);
  const listedPriceLabel = cleanText(listing.displayPrice || "") || null;
  const building = measurement(listing.measurements, "BAS");
  const land = measurement(listing.measurements, "LAS");
  const propertyType = listing.categories?.[0]?.category || "House";
  const externalId = listing.sourceId || (listing.id ? `rw:${listing.id}` : null);

  const galleryUrls = [
    ...new Set(
      (listing.images || [])
        .map((img) => img.url?.split("?")[0])
        .filter((u): u is string => Boolean(u))
    ),
  ];

  const agents = normalizeRayWhiteAgents(
    (listing.agents || []).map((a) => ({
      fullName: cleanText(a.fullName || ""),
      memberId: a.memberId ?? null,
    }))
  );

  const openHomes = parseRayWhiteInspections(listing.inspections);
  const auction = parseRayWhiteSaleEvent(listing);

  const sold = isRayWhiteListingSold({
    statusCode: listing.statusCode,
    status: listing.status,
    listingState: listing.listingState,
    displayPrice: listedPriceLabel,
  });

  const summaryBits = [
    headline || null,
    listedPriceLabel,
    building ? `Building ${building}` : null,
    land ? `Land ${land}` : null,
  ].filter(Boolean);

  return {
    source: "raywhite.co.nz",
    sourceUrl,
    title: headline || propertyAddress,
    propertyAddress,
    description: [headline, bodyMarkdown].filter(Boolean).join("\n\n") || null,
    bodyHtml: bodyHtml || null,
    bodyMarkdown: bodyMarkdown || null,
    summary: summaryBits.join(" · ") || null,
    galleryUrls,
    status: sold ? "SOLD" : "FOR_SALE",
    listedPriceLabel,
    propertyType,
    buildingArea: building,
    landArea: land,
    latitude: listing.address?.location?.lat ?? null,
    longitude: listing.address?.location?.lon ?? null,
    openHomes: openHomesToIso(openHomes),
    auctionAt: auction?.auctionAt.toISOString() ?? null,
    auctionLocation: auction?.auctionLocation ?? null,
    hints: {
      bedrooms: listing.bedrooms ?? null,
      bathrooms: listing.bathrooms ?? null,
      parking: listing.carSpaces ?? null,
      agentName: agents[0]?.fullName || "Drew Miller",
      agentMemberId: agents[0]?.memberId ?? null,
      agents,
      externalId,
      agencyName: "Ray White Mairangi Bay",
      listedPriceLabel,
      buildingArea: building,
      landArea: land,
      propertyType,
    },
  };
}

export function rayWhiteApiListingFromUnknown(
  value: unknown
): ApiListing | null {
  if (!value || typeof value !== "object") return null;
  const row = value as ApiListing;
  const id = Number(row.id);
  if (!Number.isInteger(id) || id <= 0) return null;
  return { ...row, id };
}

export function apiListingMatchesRef(
  listing: ApiListing,
  ref: RayWhiteListingRef
): boolean {
  if (ref.kind === "id") return String(listing.id) === ref.value;
  return (listing.sourceId || "").toUpperCase() === ref.value.toUpperCase();
}

export function listingFromRayWhiteApiJson(json: unknown): ApiListing | null {
  if (!json || typeof json !== "object") return null;
  const root = json as {
    data?: Array<{ value?: unknown }>;
    contents?: string;
  };
  const direct = rayWhiteApiListingFromUnknown(root.data?.[0]?.value);
  if (direct) return direct;
  if (typeof root.contents === "string") {
    try {
      return listingFromRayWhiteApiJson(JSON.parse(root.contents));
    } catch {
      return null;
    }
  }
  return rayWhiteApiListingFromUnknown(json);
}

async function fetchListingByRef(
  ref: RayWhiteListingRef
): Promise<ApiListing | null> {
  // Office API rejects `q=sourceId:MRG…` as "Query out of scope".
  // Numeric listing ids still work; MRG codes fall through to HTML.
  if (ref.kind === "sourceId") return null;
  const urls = RAYWHITE_API_HOSTS.map(
    (host) => `${host}/listings?q=id:${encodeURIComponent(ref.value)}`
  );

  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, {
          headers: FETCH_HEADERS,
          cache: "no-store",
          // @ts-expect-error Node fetch TLS option used in some runtimes
          rejectUnauthorized: false,
        });
        if (res.ok) {
          const json = await res.json();
          const listing = listingFromRayWhiteApiJson(json);
          if (listing) return listing;
        }
        if (![403, 429, 500, 502, 503].includes(res.status)) break;
      } catch {
        /* retry CloudFront / TLS blips */
      }
      await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
    }
  }

  return null;
}

/** Ray White office API — used first because listing HTML is often blocked. */
export async function fetchRayWhiteListingFromApi(
  ref: RayWhiteListingRef,
  sourceUrl: string
): Promise<ListingImportPreview | null> {
  const listing = await fetchListingByRef(ref);
  if (!listing) return null;
  const pastedHasRef =
    (listing.id != null && sourceUrl.includes(String(listing.id))) ||
    Boolean(
      listing.sourceId &&
        sourceUrl.toUpperCase().includes(listing.sourceId.toUpperCase())
    );
  const canonical = pastedHasRef
    ? sourceUrl
    : listing.links?.find((link) => link.code === "PRL")?.url || sourceUrl;
  return listingToPreview(listing, canonical);
}
