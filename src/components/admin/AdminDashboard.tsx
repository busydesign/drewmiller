"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import {
  AdminBlogManager,
  type BlogPostRow,
} from "@/components/admin/AdminBlogManager";
import {
  ADMIN_LISTING_STATUSES,
  isCurrentListingStatus,
  listingStatusLabel,
  toAdminListingStatus,
  type AdminListingStatus,
} from "@/lib/listing-status";
import { labelForListingLink } from "@/lib/listing-links";
import {
  extractRayWhiteNumericId,
  rayWhiteListingApiUrls,
} from "@/lib/listing-import/raywhite-source-id";
import {
  formatOpenHome,
  nextOpenHomeLabel,
  toNzDateTimeLocal,
  upcomingOpenHomes,
} from "@/lib/open-homes";

type ListingAgentRow = {
  id: string;
  name: string;
  isLead: boolean;
};

type ListingRow = {
  id: string;
  slug: string;
  address: string;
  suburb: string | null;
  status: string;
  published: boolean;
  sourceUrl: string | null;
  importSource: string | null;
  coverImageUrl: string | null;
  updatedAt: string;
  openHomes: Array<{
    id: string;
    startsAt: string;
    endsAt: string;
    source: "IMPORT" | "MANUAL";
  }>;
  extraLinks: Array<{
    id: string;
    label: string;
    url: string;
  }>;
  agents: ListingAgentRow[];
};

type TeamAgentOption = {
  id: string;
  name: string;
  isLead: boolean;
  rwMemberId: number | null;
};

type LeadRow = {
  id: string;
  name: string;
  email: string;
  address: string;
  createdAt: string;
};

type Props = {
  listings: ListingRow[];
  agents: TeamAgentOption[];
  leads: LeadRow[];
  blogPosts: BlogPostRow[];
  settings: {
    siteName: string;
    rateMyAgentUrl: string;
    salesCountLabel: string;
    salesVolumeLabel: string;
  } | null;
};

function agentIdsFromPreview(
  preview: Record<string, unknown> | null,
  agents: TeamAgentOption[]
): string[] {
  const hints = (preview?.hints || {}) as {
    agents?: Array<{ fullName?: string; memberId?: number | null }>;
    agentName?: string | null;
    agentMemberId?: number | null;
  };
  const rows =
    Array.isArray(hints.agents) && hints.agents.length > 0
      ? hints.agents
      : hints.agentName || hints.agentMemberId != null
        ? [
            {
              fullName: hints.agentName || "",
              memberId: hints.agentMemberId ?? null,
            },
          ]
        : [];

  const matched = rows
    .map((row) => {
      if (row.memberId != null) {
        const byId = agents.find((a) => a.rwMemberId === row.memberId);
        if (byId) return byId.id;
      }
      if (row.fullName) {
        const byName = agents.find(
          (a) => a.name.toLowerCase() === row.fullName!.toLowerCase()
        );
        if (byName) return byName.id;
      }
      return null;
    })
    .filter((id): id is string => Boolean(id));

  if (matched.length > 0) return [...new Set(matched)];
  const lead = agents.find((a) => a.isLead);
  return lead ? [lead.id] : [];
}

type TabId = "stats" | "blog" | "listings" | "leads";

const TABS: { id: TabId; label: string }[] = [
  { id: "stats", label: "Stats" },
  { id: "blog", label: "Blog" },
  { id: "listings", label: "Listings" },
  { id: "leads", label: "Leads" },
];

export function AdminDashboard({
  listings,
  agents,
  leads,
  blogPosts,
  settings,
}: Props) {
  const router = useRouter();
  const [tab, setTab] = useState<TabId>("blog");
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [importAgentIds, setImportAgentIds] = useState<string[]>([]);
  const [importStatus, setImportStatus] =
    useState<AdminListingStatus>("FOR_SALE");
  const [message, setMessage] = useState<string | null>(null);
  const [liveSlug, setLiveSlug] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<
    "ALL" | AdminListingStatus
  >("ALL");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editUrl, setEditUrl] = useState("");
  const [editAgentIds, setEditAgentIds] = useState<string[]>([]);
  const [editStatus, setEditStatus] =
    useState<AdminListingStatus>("FOR_SALE");
  const [editManualHomes, setEditManualHomes] = useState<
    Array<{ startsAt: string; endsAt: string }>
  >([]);
  const [editExtraLinks, setEditExtraLinks] = useState<
    Array<{ label: string; url: string }>
  >([]);
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [salesCountLabel, setSalesCountLabel] = useState(
    settings?.salesCountLabel || "175+"
  );
  const [salesVolumeLabel, setSalesVolumeLabel] = useState(
    settings?.salesVolumeLabel || "$205M+"
  );

  function toggleAgentId(
    ids: string[],
    setIds: (next: string[]) => void,
    agentId: string
  ) {
    if (ids.includes(agentId)) {
      setIds(ids.filter((id) => id !== agentId));
      return;
    }
    setIds([...ids, agentId]);
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return listings.filter((listing) => {
      if (statusFilter !== "ALL") {
        if (toAdminListingStatus(listing.status) !== statusFilter) return false;
      }
      if (!q) return true;
      const hay = [
        listing.address,
        listing.suburb,
        listing.slug,
        listing.sourceUrl,
        ...listing.extraLinks.map((link) => `${link.label} ${link.url}`),
        listing.importSource,
        listing.status,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return q.split(/\s+/).every((token) => hay.includes(token));
    });
  }, [listings, query, statusFilter]);

  const tabCounts: Record<TabId, number> = {
    stats: 0,
    blog: blogPosts.length,
    listings: listings.length,
    leads: leads.length,
  };

  async function saveStats() {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ salesCountLabel, salesVolumeLabel }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not save stats");
      setSalesCountLabel(data.salesCountLabel);
      setSalesVolumeLabel(data.salesVolumeLabel);
      setMessage(
        `Stats updated · ${data.salesCountLabel} sales · ${data.salesVolumeLabel}`
      );
      router.refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function fetchRayWhiteListingInBrowser(
    numericId: string | null | undefined,
    sourceUrl: string,
    coverImageUrl?: string | null
  ) {
    const id =
      numericId || extractRayWhiteNumericId(sourceUrl, coverImageUrl || "");
    if (!id) return null;
    for (const apiUrl of rayWhiteListingApiUrls(id)) {
      try {
        const res = await fetch(apiUrl, {
          headers: { Accept: "application/json" },
          cache: "no-store",
        });
        if (!res.ok) continue;
        const json = (await res.json()) as {
          data?: Array<{ value?: Record<string, unknown> }>;
        };
        const listing = json.data?.[0]?.value;
        if (listing && listing.id) return listing;
      } catch {
        /* CORS or network — try the next host */
      }
    }
    return null;
  }

  async function postListingImport(payload: Record<string, unknown>) {
    const res = await fetch("/api/admin/listing-import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as {
      error?: string;
      code?: string;
      numericId?: string | null;
      preview?: Record<string, unknown>;
      slug?: string;
      images?: number;
      updated?: boolean;
      alreadyPublished?: boolean;
      agents?: Array<{ name: string }>;
    };
    if (
      !res.ok &&
      data.code === "RAYWHITE_BLOCKED" &&
      !payload.sourceListing
    ) {
      const sourceUrl = String(payload.url || "");
      const listing = await fetchRayWhiteListingInBrowser(
        data.numericId,
        sourceUrl,
        typeof payload.coverImageUrl === "string" ? payload.coverImageUrl : null
      );
      if (listing) {
        return postListingImport({ ...payload, sourceListing: listing });
      }
    }
    if (!res.ok) throw new Error(data.error || "Import failed");
    return data;
  }

  async function previewImport() {
    setBusy(true);
    setMessage(null);
    setLiveSlug(null);
    try {
      const data = await postListingImport({ url, mode: "preview" });
      setPreview(data.preview || null);
      setImportAgentIds(agentIdsFromPreview(data.preview || null, agents));
      setImportStatus(
        data.preview?.status === "SOLD" ? "SOLD" : "FOR_SALE"
      );
      if (data.alreadyPublished && data.slug) {
        setLiveSlug(data.slug);
        setMessage(`Already live /${data.slug}`);
      }
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed");
      setPreview(null);
      setImportAgentIds([]);
    } finally {
      setBusy(false);
    }
  }

  async function publishImport(opts?: {
    listingId?: string;
    url?: string;
    agentIds?: string[];
    status?: AdminListingStatus;
    coverImageUrl?: string | null;
  }) {
    const publishUrl = (opts?.url ?? url).trim();
    if (!publishUrl) return;

    if (opts?.listingId) setRowBusyId(opts.listingId);
    else setBusy(true);
    setMessage(null);
    setLiveSlug(null);

    const agentIds =
      opts?.agentIds ??
      (opts?.listingId ? editAgentIds : importAgentIds);
    const status =
      opts?.status ??
      (opts?.listingId
        ? editingId === opts.listingId
          ? editStatus
          : toAdminListingStatus(
              listings.find((l) => l.id === opts.listingId)?.status ||
                "FOR_SALE"
            )
        : importStatus);

    try {
      const data = await postListingImport({
        url: publishUrl,
        mode: "publish",
        listingId: opts?.listingId || undefined,
        agentIds: agentIds.length > 0 ? agentIds : undefined,
        status,
        coverImageUrl: opts?.coverImageUrl || undefined,
      });
      const agentLabel = Array.isArray(data.agents)
        ? data.agents.map((a: { name: string }) => a.name).join(" · ")
        : "";
      setLiveSlug(typeof data.slug === "string" ? data.slug : null);
      setMessage(
        data.alreadyPublished
          ? `Already live /${data.slug}`
          : `${data.updated ? "Updated" : "Published"} /${data.slug} · ${data.images || 0} photos${
              agentLabel ? ` · ${agentLabel}` : ""
            }`
      );
      if (!opts?.listingId) {
        setPreview(null);
        setUrl("");
        setImportAgentIds([]);
        setImportStatus("FOR_SALE");
      }
      setEditingId(null);
      setEditUrl("");
      setEditAgentIds([]);
      router.refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
      setRowBusyId(null);
    }
  }

  async function saveListingDetails(listingId: string) {
    setRowBusyId(listingId);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/listings/${listingId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agentIds: editAgentIds,
          status: editStatus,
          openHomesManual: editManualHomes.filter(
            (home) => home.startsAt && home.endsAt
          ),
          extraLinks: editExtraLinks.filter((link) => link.url.trim()),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Could not update listing");
      const names = Array.isArray(data.agents)
        ? data.agents.map((a: { name: string }) => a.name).join(" · ")
        : "none";
      setMessage(
        `Saved · ${listingStatusLabel(editStatus)} · agents: ${names}`
      );
      setEditingId(null);
      setEditAgentIds([]);
      setEditManualHomes([]);
      setEditExtraLinks([]);
      router.refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed");
    } finally {
      setRowBusyId(null);
    }
  }

  async function deleteListing(listing: ListingRow) {
    const ok = window.confirm(
      `Delete “${listing.address}”?\n\nThis removes the page /${listing.slug} and can’t be undone.`
    );
    if (!ok) return;

    setRowBusyId(listing.id);
    setMessage(null);
    try {
      const res = await fetch(`/api/admin/listings/${listing.id}`, {
        method: "DELETE",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Delete failed");
      setMessage(`Deleted /${data.slug}`);
      if (editingId === listing.id) {
        setEditingId(null);
        setEditUrl("");
      }
      router.refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Failed");
    } finally {
      setRowBusyId(null);
    }
  }

  function startEdit(listing: ListingRow) {
    setEditingId(listing.id);
    setEditUrl(listing.sourceUrl || "");
    setEditAgentIds(
      listing.agents.length > 0
        ? listing.agents.map((a) => a.id)
        : agents.filter((a) => a.isLead).map((a) => a.id)
    );
    setEditStatus(toAdminListingStatus(listing.status));
    setEditManualHomes(
      listing.openHomes
        .filter((home) => home.source === "MANUAL")
        .map((home) => ({
          startsAt: toNzDateTimeLocal(new Date(home.startsAt)),
          endsAt: toNzDateTimeLocal(new Date(home.endsAt)),
        }))
    );
    setEditExtraLinks(
      listing.extraLinks.map((link) => ({
        label: link.label,
        url: link.url,
      }))
    );
    setMessage(null);
  }

  function statusSelect(
    name: string,
    value: AdminListingStatus,
    onChange: (next: AdminListingStatus) => void
  ) {
    return (
      <div className="flex flex-wrap gap-2">
        {ADMIN_LISTING_STATUSES.map((status) => (
          <label
            key={status}
            className={`flex cursor-pointer items-center gap-2 border px-3 py-2 text-sm ${
              value === status ? "border-ink bg-mist" : "border-line bg-paper"
            }`}
          >
            <input
              type="radio"
              name={name}
              checked={value === status}
              onChange={() => onChange(status)}
            />
            <span>{listingStatusLabel(status)}</span>
          </label>
        ))}
      </div>
    );
  }

  async function logout() {
    await fetch("/api/admin/logout", { method: "POST" });
    router.refresh();
  }

  async function syncFromRayWhite() {
    setBusy(true);
    setMessage(null);
    setLiveSlug(null);
    try {
      const res = await fetch("/api/cron/sync-listings", { method: "POST" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Sync failed");
      setMessage(
        `Ray White sync complete · ${data.updated || 0} updated · ${
          data.created || 0
        } created · ${data.closed || 0} closed`
      );
      router.refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="section" data-reveal-skip>
      <div className="shell space-y-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Admin</p>
            <h1 className="display mt-2 text-4xl">
              {settings?.siteName || "Drew Miller"} live desk
            </h1>
          </div>
          <button type="button" className="btn btn-secondary" onClick={logout}>
            Log out
          </button>
        </div>

        <div
          role="tablist"
          aria-label="Admin sections"
          className="flex flex-wrap gap-2 border-b border-line pb-3"
        >
          {TABS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                id={`admin-tab-${item.id}`}
                aria-controls={`admin-panel-${item.id}`}
                onClick={() => setTab(item.id)}
                className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "bg-charcoal text-white"
                    : "border border-line bg-paper text-ink-soft hover:text-ink"
                }`}
              >
                {item.label}
                {item.id !== "stats" ? (
                  <span
                    className={`text-xs tabular-nums ${
                      active ? "text-white/70" : "text-muted"
                    }`}
                  >
                    {tabCounts[item.id]}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>

        {tab === "stats" ? (
          <div
            role="tabpanel"
            id="admin-panel-stats"
            aria-labelledby="admin-tab-stats"
          >
            <div className="border border-line bg-paper p-6">
              <p className="eyebrow">Homepage &amp; about</p>
              <h2 className="display mt-2 text-3xl">Sales figures</h2>
              <p className="mt-2 max-w-xl text-sm text-ink-soft">
                These labels appear in the hero and awards section (e.g.{" "}
                <strong>175+</strong> and <strong>$205M+</strong>). Update when
                Drew’s totals change — weekly or monthly is fine.
              </p>
              <div className="mt-6 grid gap-4 sm:grid-cols-2">
                <label className="block text-sm">
                  <span className="text-muted">Sales count label</span>
                  <input
                    className="mt-1 w-full border border-line bg-white px-3 py-2.5"
                    value={salesCountLabel}
                    onChange={(e) => setSalesCountLabel(e.target.value)}
                    placeholder="175+"
                  />
                </label>
                <label className="block text-sm">
                  <span className="text-muted">Sales volume label</span>
                  <input
                    className="mt-1 w-full border border-line bg-white px-3 py-2.5"
                    value={salesVolumeLabel}
                    onChange={(e) => setSalesVolumeLabel(e.target.value)}
                    placeholder="$205M+"
                  />
                </label>
              </div>
              <p className="mt-3 text-xs text-muted">
                Preview: {salesCountLabel || "—"} sales ·{" "}
                {salesVolumeLabel || "—"}
              </p>
              <button
                type="button"
                className="btn btn-primary mt-6"
                onClick={saveStats}
                disabled={busy || !salesCountLabel.trim() || !salesVolumeLabel.trim()}
              >
                {busy ? "Saving…" : "Save stats"}
              </button>
              {message && tab === "stats" ? (
                <p className="mt-3 text-sm text-sea-deep">{message}</p>
              ) : null}
            </div>
          </div>
        ) : null}

        {tab === "blog" ? (
          <div
            role="tabpanel"
            id="admin-panel-blog"
            aria-labelledby="admin-tab-blog"
          >
            <AdminBlogManager posts={blogPosts} />
          </div>
        ) : null}

        {tab === "listings" ? (
          <div
            role="tabpanel"
            id="admin-panel-listings"
            aria-labelledby="admin-tab-listings"
            className="space-y-8"
          >
            <div className="border border-line bg-paper p-6">
              <p className="eyebrow">Add / refresh listing</p>
              <h2 className="display mt-2 text-3xl">Paste a listing URL</h2>
              <p className="mt-2 text-sm text-ink-soft">
                Paste a Ray White or VaultRE property URL and click{" "}
                <strong>Publish listing</strong>. VaultRE packs keep the photo
                order and are published without a price or a public pack
                link. If that campaign is already on this site, Publish will
                open the existing page instead of failing. Preview is optional.
              </p>
              <div className="mt-4 flex flex-col gap-3 md:flex-row">
                <input
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="https://rwmairangibay.co.nz/properties/.../3525909"
                  className="flex-1 border border-line px-3 py-3 text-sm"
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={previewImport}
                  disabled={busy || !url}
                >
                  Preview
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => publishImport()}
                  disabled={busy || !url}
                >
                  Publish listing
                </button>
              </div>
              <div className="mt-4">
                <p className="text-xs font-bold uppercase tracking-[0.12em] text-ink-soft">
                  Status
                </p>
                <div className="mt-2">
                  {statusSelect("import-status", importStatus, setImportStatus)}
                </div>
              </div>
              <div className="mt-4">
                <p className="text-xs font-bold uppercase tracking-[0.12em] text-ink-soft">
                  Agents on this listing
                </p>
                <p className="mt-1 text-xs text-ink-soft">
                  First ticked agent is the lead. Order is top → bottom.
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {agents.map((agent) => {
                    const checked = importAgentIds.includes(agent.id);
                    const lead =
                      checked && importAgentIds[0] === agent.id;
                    return (
                      <label
                        key={agent.id}
                        className={`flex cursor-pointer items-center gap-2 border px-3 py-2 text-sm ${
                          checked
                            ? "border-ink bg-mist"
                            : "border-line bg-paper"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            toggleAgentId(
                              importAgentIds,
                              setImportAgentIds,
                              agent.id
                            )
                          }
                        />
                        <span>
                          {agent.name}
                          {lead ? (
                            <span className="ml-1 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-soft">
                              Lead
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
              {message ? (
                <p className="mt-3 text-sm text-sea-deep">
                  {message}
                  {liveSlug ? (
                    <>
                      {" "}
                      <Link
                        href={`/${liveSlug}`}
                        target="_blank"
                        className="underline"
                      >
                        Open live page
                      </Link>
                      {" · "}
                      <Link href="/listings" target="_blank" className="underline">
                        Current listings
                      </Link>
                    </>
                  ) : null}
                </p>
              ) : null}
              {preview ? (
                <div className="mt-4 space-y-3">
                  <div className="grid gap-2 text-sm md:grid-cols-2">
                    <p>
                      <span className="font-bold">Source:</span>{" "}
                      {String(preview.source || "")}
                    </p>
                    <p>
                      <span className="font-bold">Address:</span>{" "}
                      {String(preview.propertyAddress || "")}
                    </p>
                    <p>
                      <span className="font-bold">Price:</span>{" "}
                      {String(preview.listedPriceLabel || "—")}
                    </p>
                    <p>
                      <span className="font-bold">Photos:</span>{" "}
                      {Array.isArray(preview.galleryUrls)
                        ? preview.galleryUrls.length
                        : 0}
                    </p>
                    <p className="md:col-span-2">
                      <span className="font-bold">Open homes:</span>{" "}
                      {(() => {
                        const homes = Array.isArray(preview.openHomes)
                          ? (preview.openHomes as Array<{
                              startsAt?: string;
                              endsAt?: string;
                            }>)
                          : [];
                        const upcoming = upcomingOpenHomes(
                          homes
                            .map((home) => ({
                              startsAt: new Date(home.startsAt || ""),
                              endsAt: new Date(home.endsAt || ""),
                            }))
                            .filter(
                              (home) =>
                                !Number.isNaN(home.startsAt.getTime()) &&
                                !Number.isNaN(home.endsAt.getTime())
                            )
                        );
                        return upcoming.length > 0
                          ? upcoming
                              .map((home) => formatOpenHome(home).compact)
                              .join(" · ")
                          : "—";
                      })()}
                    </p>
                    <p className="md:col-span-2">
                      <span className="font-bold">Ray White agents:</span>{" "}
                      {(() => {
                        const hints = (preview.hints || {}) as {
                          agents?: Array<{ fullName?: string }>;
                        };
                        const names = (hints.agents || [])
                          .map((a) => a.fullName)
                          .filter(Boolean);
                        return names.length > 0 ? names.join(" · ") : "—";
                      })()}
                    </p>
                  </div>
                </div>
              ) : null}
            </div>

            <div>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <h2 className="display text-3xl">Listings</h2>
                  <p className="mt-1 text-sm text-ink-soft">
                    {filtered.length} shown · {listings.length} total
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className="border border-line px-3 py-1.5 text-xs font-bold uppercase tracking-[0.1em]"
                    onClick={syncFromRayWhite}
                    disabled={busy}
                  >
                    {busy ? "Syncing…" : "Sync from Ray White"}
                  </button>
                  {(
                    [
                      ["ALL", "All"],
                      ["FOR_SALE", "For Sale"],
                      ["SOLD", "Sold"],
                      ["WITHDRAWN", "Withdrawn"],
                    ] as const
                  ).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setStatusFilter(value)}
                      className={`px-3 py-1.5 text-xs font-black uppercase tracking-[0.12em] ${
                        statusFilter === value
                          ? "bg-rw-yellow text-ink"
                          : "border border-line bg-paper text-ink-soft"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="mt-4 block">
                <span className="sr-only">Search listings</span>
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search address, suburb, slug, source…"
                  className="w-full border border-line px-3 py-3 text-sm"
                />
              </label>

              <ul className="mt-4 divide-y divide-line border border-line bg-paper">
                {filtered.length === 0 ? (
                  <li className="px-4 py-6 text-sm text-ink-soft">
                    No listings match that search.
                  </li>
                ) : null}
                {filtered.map((listing) => {
                  const rowBusy = rowBusyId === listing.id;
                  const isEditing = editingId === listing.id;
                  const isCurrent = isCurrentListingStatus(listing.status);
                  const statusLabel = listingStatusLabel(listing.status);
                  return (
                    <li key={listing.id} className="px-4 py-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link
                              href={`/${listing.slug}`}
                              className="font-medium underline"
                              target="_blank"
                            >
                              {listing.address}
                            </Link>
                            <span
                              className={`px-1.5 py-0.5 text-[10px] font-black uppercase tracking-[0.12em] ${
                                isCurrent
                                  ? "bg-rw-yellow text-ink"
                                  : listing.status === "WITHDRAWN" ||
                                      listing.status === "ARCHIVED"
                                    ? "bg-charcoal-soft text-white"
                                    : "bg-charcoal text-white"
                              }`}
                            >
                              {statusLabel}
                            </span>
                            {!listing.published ? (
                              <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-ink-soft">
                                Unpublished
                              </span>
                            ) : null}
                          </div>
                          <p className="mt-1 text-sm text-ink-soft">
                            {listing.suburb || "North Shore"} · /{listing.slug}
                            {listing.importSource
                              ? ` · ${listing.importSource}`
                              : ""}
                          </p>
                          <p className="mt-1 text-sm text-ink-soft">
                            Agents:{" "}
                            {listing.agents.length > 0
                              ? listing.agents
                                  .map((a) =>
                                    a.isLead ? `${a.name} (lead)` : a.name
                                  )
                                  .join(" · ")
                              : "—"}
                          </p>
                          {isCurrent &&
                          nextOpenHomeLabel(
                            listing.openHomes.map((home) => ({
                              startsAt: new Date(home.startsAt),
                              endsAt: new Date(home.endsAt),
                            }))
                          ) ? (
                            <p className="mt-1 text-sm text-ink-soft">
                              Next open:{" "}
                              {nextOpenHomeLabel(
                                listing.openHomes.map((home) => ({
                                  startsAt: new Date(home.startsAt),
                                  endsAt: new Date(home.endsAt),
                                }))
                              )}
                            </p>
                          ) : null}
                          {listing.sourceUrl ? (
                            <a
                              href={listing.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="mt-1 block truncate text-xs text-ink-soft underline"
                            >
                              {listing.sourceUrl}
                            </a>
                          ) : null}
                          {listing.extraLinks.map((link) => (
                            <a
                              key={link.id}
                              href={link.url}
                              target="_blank"
                              rel="noreferrer"
                              className="mt-1 block truncate text-xs text-ink-soft underline"
                            >
                              {link.label}: {link.url}
                            </a>
                          ))}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            className="border border-line px-3 py-1.5 text-xs font-bold uppercase tracking-[0.1em]"
                            onClick={() => startEdit(listing)}
                            disabled={rowBusy}
                          >
                            Edit
                          </button>
                          {listing.sourceUrl ? (
                            <button
                              type="button"
                              className="border border-line px-3 py-1.5 text-xs font-bold uppercase tracking-[0.1em]"
                              onClick={() =>
                                publishImport({
                                  listingId: listing.id,
                                  url: listing.sourceUrl || undefined,
                                  coverImageUrl: listing.coverImageUrl,
                                })
                              }
                              disabled={rowBusy || !listing.sourceUrl}
                            >
                              {rowBusy ? "Working…" : "Refresh"}
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="border border-line px-3 py-1.5 text-xs font-bold uppercase tracking-[0.1em] text-[#b42318]"
                            onClick={() => deleteListing(listing)}
                            disabled={rowBusy}
                          >
                            Delete
                          </button>
                        </div>
                      </div>

                      {isEditing ? (
                        <div className="mt-3 space-y-4 border border-line bg-mist p-3">
                          <div>
                            <p className="text-xs font-bold uppercase tracking-[0.12em] text-ink-soft">
                              Status
                            </p>
                            <p className="mt-1 text-xs text-ink-soft">
                              Choose Sold, then click{" "}
                              <strong>Save listing details</strong>. That
                              updates Drew’s site without fetching Ray White.
                            </p>
                            <div className="mt-2">
                              {statusSelect(
                                `edit-status-${listing.id}`,
                                editStatus,
                                setEditStatus
                              )}
                            </div>
                          </div>
                          <div>
                            <p className="text-xs font-bold uppercase tracking-[0.12em] text-ink-soft">
                              Agents
                            </p>
                            <p className="mt-1 text-xs text-ink-soft">
                              First ticked agent is the lead.
                            </p>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {agents.map((agent) => {
                                const checked = editAgentIds.includes(agent.id);
                                const lead =
                                  checked && editAgentIds[0] === agent.id;
                                return (
                                  <label
                                    key={agent.id}
                                    className={`flex cursor-pointer items-center gap-2 border bg-paper px-3 py-2 text-sm ${
                                      checked ? "border-ink" : "border-line"
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        toggleAgentId(
                                          editAgentIds,
                                          setEditAgentIds,
                                          agent.id
                                        )
                                      }
                                    />
                                    <span>
                                      {agent.name}
                                      {lead ? (
                                        <span className="ml-1 text-[10px] font-bold uppercase tracking-[0.12em] text-ink-soft">
                                          Lead
                                        </span>
                                      ) : null}
                                    </span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>

                          <div>
                            <p className="text-xs font-bold uppercase tracking-[0.12em] text-ink-soft">
                              Open homes
                            </p>
                            <p className="mt-1 text-xs text-ink-soft">
                              Times from Ray White update on the daily sync.
                              Extra times below stay even when Ray White
                              changes.
                            </p>
                            {listing.openHomes.filter(
                              (home) => home.source === "IMPORT"
                            ).length > 0 ? (
                              <ul className="mt-2 space-y-1 text-sm">
                                {listing.openHomes
                                  .filter((home) => home.source === "IMPORT")
                                  .map((home) => (
                                    <li key={home.id} className="text-ink-soft">
                                      {formatOpenHome({
                                        startsAt: new Date(home.startsAt),
                                        endsAt: new Date(home.endsAt),
                                      }).compact}{" "}
                                      <span className="text-[10px] font-bold uppercase tracking-[0.12em]">
                                        Ray White
                                      </span>
                                    </li>
                                  ))}
                              </ul>
                            ) : (
                              <p className="mt-2 text-sm text-ink-soft">
                                No Ray White open homes on file.
                              </p>
                            )}
                            <div className="mt-3 space-y-2">
                              {editManualHomes.map((home, index) => (
                                <div
                                  key={`${home.startsAt}-${index}`}
                                  className="flex flex-col gap-2 sm:flex-row sm:items-center"
                                >
                                  <label className="flex-1 text-xs text-ink-soft">
                                    Start
                                    <input
                                      type="datetime-local"
                                      value={home.startsAt}
                                      onChange={(e) => {
                                        const startsAt = e.target.value;
                                        setEditManualHomes((rows) =>
                                          rows.map((row, i) =>
                                            i === index
                                              ? {
                                                  startsAt,
                                                  endsAt: row.endsAt || startsAt,
                                                }
                                              : row
                                          )
                                        );
                                      }}
                                      className="mt-1 w-full border border-line bg-paper px-2 py-1.5 text-sm"
                                    />
                                  </label>
                                  <label className="flex-1 text-xs text-ink-soft">
                                    Finish
                                    <input
                                      type="datetime-local"
                                      value={home.endsAt}
                                      onChange={(e) => {
                                        const endsAt = e.target.value;
                                        setEditManualHomes((rows) =>
                                          rows.map((row, i) =>
                                            i === index ? { ...row, endsAt } : row
                                          )
                                        );
                                      }}
                                      className="mt-1 w-full border border-line bg-paper px-2 py-1.5 text-sm"
                                    />
                                  </label>
                                  <button
                                    type="button"
                                    className="border border-line px-3 py-1.5 text-xs font-bold uppercase tracking-[0.1em] text-[#b42318]"
                                    onClick={() =>
                                      setEditManualHomes((rows) =>
                                        rows.filter((_, i) => i !== index)
                                      )
                                    }
                                  >
                                    Remove
                                  </button>
                                </div>
                              ))}
                              <button
                                type="button"
                                className="border border-line px-3 py-1.5 text-xs font-bold uppercase tracking-[0.1em]"
                                onClick={() =>
                                  setEditManualHomes((rows) => [
                                    ...rows,
                                    { startsAt: "", endsAt: "" },
                                  ])
                                }
                              >
                                Add extra time
                              </button>
                            </div>
                            <p className="mt-5 text-xs font-bold uppercase tracking-[0.12em] text-ink-soft">
                              Extra listing links
                            </p>
                            <p className="mt-1 text-xs text-ink-soft">
                              Extra buyer links shown on the public listing.
                              VaultRE packs stay off the site because they
                              include pricing. Ray White stays on{" "}
                              <strong>source URL</strong> above.
                            </p>
                            <div className="mt-3 space-y-2">
                              {editExtraLinks.map((link, index) => (
                                <div
                                  key={`${link.url}-${index}`}
                                  className="flex flex-col gap-2 sm:flex-row sm:items-end"
                                >
                                  <label className="flex-1 text-xs text-ink-soft">
                                    URL
                                    <input
                                      type="text"
                                      inputMode="url"
                                      autoComplete="off"
                                      value={link.url}
                                      onChange={(e) => {
                                        const url = e.target.value;
                                        setEditExtraLinks((rows) =>
                                          rows.map((row, i) =>
                                            i === index
                                              ? {
                                                  url,
                                                  label: row.label,
                                                }
                                              : row
                                          )
                                        );
                                      }}
                                      placeholder="https://files.vaultre.com.au/cgi-bin/viewproperty.cgi?t=..."
                                      className="mt-1 w-full border border-line bg-paper px-2 py-1.5 text-sm"
                                    />
                                  </label>
                                  <label className="sm:w-48 text-xs text-ink-soft">
                                    Button label
                                    <input
                                      value={link.label}
                                      onChange={(e) => {
                                        const label = e.target.value;
                                        setEditExtraLinks((rows) =>
                                          rows.map((row, i) =>
                                            i === index
                                              ? { ...row, label }
                                              : row
                                          )
                                        );
                                      }}
                                      placeholder={
                                        link.url.trim()
                                          ? labelForListingLink(link.url)
                                          : "Property information"
                                      }
                                      className="mt-1 w-full border border-line bg-paper px-2 py-1.5 text-sm"
                                    />
                                  </label>
                                  <button
                                    type="button"
                                    className="border border-line px-3 py-1.5 text-xs font-bold uppercase tracking-[0.1em] text-[#b42318]"
                                    onClick={() =>
                                      setEditExtraLinks((rows) =>
                                        rows.filter((_, i) => i !== index)
                                      )
                                    }
                                  >
                                    Remove
                                  </button>
                                </div>
                              ))}
                              <button
                                type="button"
                                className="border border-line px-3 py-1.5 text-xs font-bold uppercase tracking-[0.1em]"
                                onClick={() =>
                                  setEditExtraLinks((rows) => [
                                    ...rows,
                                    { label: "", url: "" },
                                  ])
                                }
                              >
                                Add extra link
                              </button>
                            </div>
                            <button
                              type="button"
                              className="btn btn-secondary mt-3 !px-3 !py-2 text-xs"
                              disabled={rowBusy}
                              onClick={() => saveListingDetails(listing.id)}
                            >
                              {rowBusy ? "Saving…" : "Save listing details"}
                            </button>
                          </div>

                          <div>
                            <p className="text-xs font-bold uppercase tracking-[0.12em] text-ink-soft">
                              Update from external URL
                            </p>
                            <p className="mt-1 text-xs text-ink-soft">
                              Paste a Ray White / office / VaultRE / homes
                              link. VaultRE keeps photo order and does not add
                              a price or a public pack link. This refreshes
                              photos and details on{" "}
                              <strong>/{listing.slug}</strong> without creating a
                              duplicate page. Ticked agents above are applied
                              too.
                            </p>
                            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                              <input
                                value={editUrl}
                                onChange={(e) => setEditUrl(e.target.value)}
                                placeholder="https://www.raywhite.co.nz/..."
                                className="flex-1 border border-line bg-paper px-3 py-2 text-sm"
                              />
                              <button
                                type="button"
                                className="btn btn-primary !px-3 !py-2 text-xs"
                                disabled={rowBusy || !editUrl.trim()}
                                onClick={() =>
                                  publishImport({
                                    listingId: listing.id,
                                    url: editUrl,
                                    agentIds: editAgentIds,
                                    status: editStatus,
                                    coverImageUrl: listing.coverImageUrl,
                                  })
                                }
                              >
                                {rowBusy ? "Updating…" : "Update listing"}
                              </button>
                              <button
                                type="button"
                                className="btn btn-secondary !px-3 !py-2 text-xs"
                                onClick={() => {
                                  setEditingId(null);
                                  setEditUrl("");
                                  setEditAgentIds([]);
                                  setEditManualHomes([]);
                                  setEditExtraLinks([]);
                                }}
                                disabled={rowBusy}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        ) : null}

        {tab === "leads" ? (
          <div
            role="tabpanel"
            id="admin-panel-leads"
            aria-labelledby="admin-tab-leads"
          >
            <div className="border border-line bg-paper p-6">
              <p className="eyebrow">Enquiries</p>
              <h2 className="display mt-2 text-3xl">Appraisal leads</h2>
              <p className="mt-2 text-sm text-ink-soft">
                Latest appraisal form submissions.
              </p>
              <ul className="mt-6 divide-y divide-line border border-line">
                {leads.length === 0 ? (
                  <li className="px-4 py-6 text-sm text-ink-soft">
                    No leads yet.
                  </li>
                ) : null}
                {leads.map((lead) => (
                  <li key={lead.id} className="px-4 py-4 text-sm">
                    <p className="font-medium">
                      {lead.name} ·{" "}
                      <a
                        href={`mailto:${lead.email}`}
                        className="underline"
                      >
                        {lead.email}
                      </a>
                    </p>
                    <p className="mt-1 text-ink-soft">{lead.address}</p>
                    <p className="mt-1 text-xs text-muted">
                      {new Date(lead.createdAt).toLocaleString("en-NZ")}
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
