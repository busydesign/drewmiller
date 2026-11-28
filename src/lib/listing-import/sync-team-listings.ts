import { prisma } from "@/lib/db";
import { decodeHtmlEntities } from "@/lib/listing-import/decode-html";
import {
  parseRayWhiteInspections,
  parseRayWhiteSaleEvent,
  type RayWhiteAuction,
  type RayWhiteInspection,
} from "@/lib/listing-import/parse-inspections";
import { replaceImportedOpenHomes } from "@/lib/listing-import/save-open-homes";
import {
  isDollarPriceLabel,
  isRayWhiteListingSold,
} from "@/lib/listing-import/raywhite-sold";
import { slugify } from "@/lib/slugify";
import { TEAM_MEMBER_IDS } from "@/lib/team";

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const API = "https://rwmairangibay.co.nz/api/proxy/v1";

type ApiAgent = {
  memberId?: number;
  fullName?: string;
};

type ApiListing = {
  id: number;
  sourceId?: string;
  title?: string;
  description?: string;
  displayPrice?: string;
  bedrooms?: number;
  bathrooms?: number;
  carSpaces?: number;
  status?: string;
  statusCode?: string;
  underOffer?: boolean;
  creationTime?: string;
  updatedAt?: string;
  address?: {
    unitNumber?: string;
    streetNumber?: string;
    streetName?: string;
    streetType?: string;
    suburb?: string;
    region?: string;
    location?: { lat?: number; lon?: number };
    formatted?: string;
  };
  images?: Array<{ url?: string }>;
  measurements?: Array<{ code?: string; name?: string; value?: number }>;
  categories?: Array<{ category?: string }>;
  agents?: ApiAgent[];
  links?: Array<{ url?: string; code?: string }>;
  inspections?: RayWhiteInspection[];
  auction?: RayWhiteAuction | null;
  setSaleDate?: string | null;
};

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

function formatAddress(
  address?: ApiListing["address"] & { unitNumber?: string }
) {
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

  const suburb = titleCase(address.suburb);
  const region = titleCase(address.region);
  const locality = [suburb, region].filter(Boolean).join(", ");
  return [street, locality].filter(Boolean).join(", ");
}

function formatArea(value: number, hint: string) {
  if (/land/i.test(hint) && value >= 10000) {
    const ha = value / 10000;
    return `${Number.isInteger(ha) ? ha : ha.toFixed(2)} ha`;
  }
  return `${value} m2`;
}

function measurement(
  rows: ApiListing["measurements"],
  code: string
): string | null {
  const row = rows?.find((r) => r.code === code && r.value != null);
  if (!row?.value) return null;
  return formatArea(row.value, row.name || code);
}

async function fetchMemberListings(
  memberId: number,
  statusCode: "CUR" | "SLD"
): Promise<ApiListing[]> {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
  const url = `${API}/listings?rpp=100&q=memberId:${memberId}&statusCode=${statusCode}&listingStateCode=ACT`;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": UA,
          Accept: "application/json",
          "Accept-Language": "en-NZ,en;q=0.9",
          Referer: "https://rwmairangibay.co.nz/",
        },
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as {
          data?: Array<{ value?: ApiListing }>;
        };
        return (json.data || [])
          .map((row) => row.value)
          .filter((v): v is ApiListing => Boolean(v?.id))
          .filter((v) => (v.agents || []).some((a) => a.memberId === memberId));
      }
      lastError = new Error(`Listings API ${res.status} for ${memberId}`);
      if (![403, 429, 500, 502, 503].includes(res.status)) throw lastError;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
    await new Promise((resolve) => setTimeout(resolve, 400 * (attempt + 1)));
  }

  throw lastError || new Error(`Listings API failed for ${memberId}`);
}

export type TeamListingSyncResult = {
  created: number;
  updated: number;
  closed: number;
  total: number;
};

async function markListingOffMarket(
  listing: { id: string; address: string; title: string },
  status: "SOLD" | "WITHDRAWN",
  log: (message: string) => void
) {
  const label = status === "SOLD" ? "Sold" : "Withdrawn";
  await prisma.listing.update({
    where: { id: listing.id },
    data: {
      status,
      featured: false,
      listedPriceLabel: null,
      auctionAt: null,
      auctionLocation: null,
      seoTitle: `${listing.address || listing.title} | ${label} with Drew Miller`,
      ...(status === "SOLD" ? { soldDate: new Date() } : {}),
    },
  });
  await prisma.listingOpenHome.deleteMany({ where: { listingId: listing.id } });
  log(`× ${listing.address} · closed as ${status}`);
}

export async function syncTeamListings(
  log: (message: string) => void = console.log
): Promise<TeamListingSyncResult> {
  const agents = await prisma.agent.findMany({
    where: { rwMemberId: { in: [...TEAM_MEMBER_IDS] } },
  });
  const byMemberId = new Map(
    agents.filter((a) => a.rwMemberId != null).map((a) => [a.rwMemberId!, a])
  );
  if (byMemberId.size === 0) {
    throw new Error("No team agents in DB — run npm run db:seed-team first");
  }

  const listings = new Map<number, ApiListing>();
  const currentExternalIds = new Set<string>();
  for (const memberId of TEAM_MEMBER_IDS) {
    const current = await fetchMemberListings(memberId, "CUR");
    const sold = await fetchMemberListings(memberId, "SLD");
    log(`member ${memberId}: ${current.length} current, ${sold.length} sold`);
    for (const row of current) {
      listings.set(row.id, row);
      currentExternalIds.add(row.sourceId || `rw:${row.id}`);
    }
    for (const row of sold) {
      if (!listings.has(row.id)) listings.set(row.id, row);
    }
  }

  let created = 0;
  let updated = 0;
  let closed = 0;

  for (const listing of listings.values()) {
    const address = formatAddress(listing.address) || listing.title || "Listing";
    const externalId = listing.sourceId || `rw:${listing.id}`;
    const leadMemberId = listing.agents?.[0]?.memberId ?? null;
    const teamAgents = (listing.agents || [])
      .map((a, index) => {
        if (a.memberId == null) return null;
        const agent = byMemberId.get(a.memberId);
        if (!agent) return null;
        return {
          agent,
          index,
          isLead: a.memberId === leadMemberId,
        };
      })
      .filter(
        (
          row
        ): row is {
          agent: (typeof agents)[number];
          index: number;
          isLead: boolean;
        } => Boolean(row)
      );

    if (teamAgents.length > 0 && !teamAgents.some((row) => row.isLead)) {
      teamAgents[0].isLead = true;
    }
    const orderedTeamAgents = teamAgents.map((row, index) => ({
      ...row,
      index,
    }));
    const leadAgent =
      orderedTeamAgents.find((a) => a.isLead)?.agent ||
      orderedTeamAgents[0]?.agent ||
      null;
    const headline = decodeHtmlEntities(listing.title || "").trim();
    const bodyHtml = (listing.description || "").trim();
    const bodyMarkdown = stripTags(bodyHtml);
    const listedPriceLabel =
      decodeHtmlEntities(listing.displayPrice || "").trim() || null;
    const building = measurement(listing.measurements, "BAS");
    const land = measurement(listing.measurements, "LAS");
    const galleryUrls = [
      ...new Set(
        (listing.images || [])
          .map((img) => img.url?.split("?")[0])
          .filter((u): u is string => Boolean(u))
      ),
    ];
    const shortUrl =
      listing.links?.find((l) => l.code === "PRL")?.url ||
      `https://rwmairangibay.co.nz/${externalId}`;
    const sourceUrl = shortUrl;
    const summary = [
      headline || null,
      listedPriceLabel,
      building ? `Building ${building}` : null,
      land ? `Land ${land}` : null,
    ]
      .filter(Boolean)
      .join(" · ");

    const isSold = isRayWhiteListingSold({
      statusCode: listing.statusCode,
      status: listing.status,
      displayPrice: listedPriceLabel,
    });
    const status = isSold
      ? "SOLD"
      : listing.underOffer
        ? "UNDER_OFFER"
        : "FOR_SALE";
    const openHomes = isSold
      ? []
      : parseRayWhiteInspections(listing.inspections);
    const auction = isSold ? null : parseRayWhiteSaleEvent(listing);

    const streetHint = [
      listing.address?.streetNumber,
      listing.address?.streetName,
    ]
      .filter(Boolean)
      .join(" ");

    const existing =
      (await prisma.listing.findUnique({ where: { externalId } })) ||
      (await prisma.listing.findFirst({
        where: {
          OR: [
            { sourceUrl },
            { sourceUrl: { contains: externalId } },
            { sourceUrl: { contains: String(listing.id) } },
            ...(streetHint && !isSold
              ? [
                  {
                    address: { contains: streetHint },
                    status: {
                      in: ["FOR_SALE", "UNDER_OFFER", "COMING_SOON"] as Array<
                        "FOR_SALE" | "UNDER_OFFER" | "COMING_SOON"
                      >,
                    },
                  },
                ]
              : []),
          ],
        },
      }));

    if (
      existing &&
      !isSold &&
      (existing.status === "SOLD" || existing.status === "WITHDRAWN")
    ) {
      log(`↷ ${address} · kept ${existing.status}`);
      continue;
    }

    const listedAt =
      existing?.listedAt ??
      (listing.creationTime ? new Date(listing.creationTime) : new Date());

    let slug = existing?.slug;
    if (!slug) {
      let base = `${isSold ? "" : "for-sale-"}${slugify(address)}`.replace(
        /^-+/,
        ""
      );
      if (!isSold && !base.startsWith("for-sale-")) {
        base = `for-sale-${base}`;
      }
      slug = base;
      let i = 2;
      while (await prisma.listing.findUnique({ where: { slug } })) {
        slug = `${base}-${i++}`;
      }
    }

    const data = {
      slug,
      title: address,
      address,
      suburb: titleCase(listing.address?.suburb) || null,
      status: status as "FOR_SALE" | "UNDER_OFFER" | "SOLD",
      summary,
      bodyMarkdown: bodyMarkdown || null,
      bodyHtml: bodyHtml || null,
      coverImageUrl: galleryUrls[0] || null,
      bedrooms: listing.bedrooms ?? null,
      bathrooms: listing.bathrooms ?? null,
      parking: listing.carSpaces ?? null,
      propertyType: listing.categories?.[0]?.category || "House",
      listedPriceLabel: isSold ? null : listedPriceLabel,
      listedAt,
      sourceUrl,
      importSource: "raywhite.co.nz",
      externalId,
      leadAgentId: leadAgent?.id ?? null,
      latitude: listing.address?.location?.lat ?? null,
      longitude: listing.address?.location?.lon ?? null,
      auctionAt: auction?.auctionAt ?? null,
      auctionLocation: auction?.auctionLocation ?? null,
      seoTitle: `${address} | ${isSold ? "Sold" : "For sale"} with Drew Miller`,
      seoDescription: bodyMarkdown.slice(0, 160).replace(/\s+/g, " "),
      published: true,
      featured: !isSold,
    };

    if (existing?.importSource === "vaultre.com.au") {
      const campaignLabel = isSold
        ? null
        : isDollarPriceLabel(listedPriceLabel)
          ? existing.listedPriceLabel
          : listedPriceLabel;
      await prisma.listing.update({
        where: { id: existing.id },
        data: {
          listedPriceLabel: campaignLabel,
          auctionAt: auction?.auctionAt ?? null,
          auctionLocation: auction?.auctionLocation ?? null,
          status: status as "FOR_SALE" | "UNDER_OFFER" | "SOLD",
        },
      });
      if (isSold) {
        await prisma.listingOpenHome.deleteMany({
          where: { listingId: existing.id },
        });
      } else {
        await replaceImportedOpenHomes(existing.id, openHomes);
      }
      updated++;
      log(`↻ ${existing.address} · campaign times only (${status})`);
      continue;
    }

    const saved = existing
      ? await prisma.listing.update({
          where: { id: existing.id },
          data: {
            ...data,
            images: {
              deleteMany: {},
              create: galleryUrls.slice(0, 60).map((url, sortOrder) => ({
                url,
                alt: address,
                sortOrder,
              })),
            },
          },
        })
      : await prisma.listing.create({
          data: {
            ...data,
            images: {
              create: galleryUrls.slice(0, 60).map((url, sortOrder) => ({
                url,
                alt: address,
                sortOrder,
              })),
            },
          },
        });

    await prisma.listingAgent.deleteMany({ where: { listingId: saved.id } });
    if (orderedTeamAgents.length > 0) {
      await prisma.listingAgent.createMany({
        data: orderedTeamAgents.map(({ agent, index, isLead }) => ({
          listingId: saved.id,
          agentId: agent.id,
          isLead,
          sortOrder: index,
        })),
      });
    }

    if (isSold) {
      await prisma.listingOpenHome.deleteMany({ where: { listingId: saved.id } });
    } else {
      await replaceImportedOpenHomes(saved.id, openHomes);
    }

    if (existing) {
      updated++;
      log(`↻ ${address} · ${leadAgent?.name || "no agent"} (${status})`);
    } else {
      created++;
      log(`+ ${address} · ${leadAgent?.name || "no agent"} (${status})`);
    }
  }

  if (currentExternalIds.size > 0) {
    const stale = await prisma.listing.findMany({
      where: {
        published: true,
        status: { in: ["FOR_SALE", "UNDER_OFFER", "COMING_SOON"] },
        importSource: "raywhite.co.nz",
        externalId: { notIn: [...currentExternalIds] },
      },
      select: { id: true, address: true, title: true, externalId: true },
    });
    for (const listing of stale) {
      await markListingOffMarket(listing, "SOLD", log);
      closed++;
    }
  }

  log(
    `Done. ${created} created, ${updated} updated, ${closed} closed, ${listings.size} team listings.`
  );
  return { created, updated, closed, total: listings.size };
}
