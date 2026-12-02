"use client";
import { useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Check, Edit3, Plus, RefreshCw, Star, Trash2, Upload, X } from "lucide-react";

type ReviewRow = {
  id: string;
  review_type: "product" | "brand";
  customer_name: string;
  review_title?: string | null;
  review_text: string;
  rating: number;
  product_title?: string | null;
  product_handle?: string | null;
  product_url?: string | null;
  product_image_url?: string | null;
  media_url?: string | null;
  media_type?: "image" | "video" | null;
  is_verified_purchase: boolean;
  is_published: boolean;
  is_featured: boolean;
  review_date: string;
  sort_order: number;
};

type Draft = Omit<ReviewRow, "id">;
const today = () => new Date().toISOString().slice(0, 10);
const freshDraft = (): Draft => ({
  review_type: "brand",
  customer_name: "",
  review_title: "",
  review_text: "",
  rating: 5,
  product_title: "",
  product_handle: "",
  product_url: "",
  product_image_url: "",
  media_url: "",
  media_type: "image",
  is_verified_purchase: false,
  is_published: false,
  is_featured: false,
  review_date: today(),
  sort_order: 0,
});

function parseCsv(source: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"' && quoted && source[i + 1] === '"') { value += '"'; i++; }
    else if (char === '"') quoted = !quoted;
    else if (char === "," && !quoted) { row.push(value); value = ""; }
    else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && source[i + 1] === "\n") i++;
      row.push(value); value = "";
      if (row.some((cell) => cell.trim() !== "")) rows.push(row);
      row = [];
    } else value += char;
  }
  row.push(value);
  if (row.some((cell) => cell.trim() !== "")) rows.push(row);
  return rows;
}

const truthy = (value: string) => ["true", "1", "yes", "y", "published", "ok", "verified"].includes(value.trim().toLowerCase());
const stableHash = (value: string) => {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) { hash ^= value.charCodeAt(i); hash = Math.imul(hash, 16777619); }
  return (hash >>> 0).toString(16);
};

export default function ReviewsWorkspace({
  rows,
  loading,
  supabase,
  userId,
  onRefresh,
}: {
  rows: ReviewRow[];
  loading: boolean;
  supabase: SupabaseClient;
  userId: string;
  onRefresh: () => Promise<void>;
}) {
  const [draft, setDraft] = useState<Draft>(freshDraft());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("all");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [importNotice, setImportNotice] = useState("");

  const visible = useMemo(
    () => rows.filter((row) => filter === "all" || (filter === "published" && row.is_published) || (filter === "pending" && !row.is_published) || (filter === "product" && row.review_type === "product") || (filter === "brand" && row.review_type === "brand")),
    [rows, filter],
  );

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
  };

  const edit = (row: ReviewRow) => {
    setEditingId(row.id);
    setDraft({
      review_type: row.review_type,
      customer_name: row.customer_name,
      review_title: row.review_title ?? "",
      review_text: row.review_text,
      rating: row.rating,
      product_title: row.product_title ?? "",
      product_handle: row.product_handle ?? "",
      product_url: row.product_url ?? "",
      product_image_url: row.product_image_url ?? "",
      media_url: row.media_url ?? "",
      media_type: row.media_type ?? "image",
      is_verified_purchase: row.is_verified_purchase,
      is_published: row.is_published,
      is_featured: row.is_featured,
      review_date: row.review_date || today(),
      sort_order: row.sort_order ?? 0,
    });
    setNotice("");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const importCsv = async (file?: File) => {
    if (!file) return;
    setImporting(true);
    setImportNotice("");
    try {
      const parsed = parseCsv(await file.text());
      if (parsed.length < 2) throw new Error("The CSV file has no review rows.");
      const headers = parsed[0].map((header) => header.replace(/^\\uFEFF/, "").trim().toLowerCase().replace(/[ -]+/g, "_"));
      const records = parsed.slice(1).map((cells) => {
        const row = Object.fromEntries(headers.map((header, index) => [header, String(cells[index] ?? "").trim()]));
        const pick = (...keys: string[]) => {
          for (const key of keys) if (row[key]) return row[key];
          return "";
        };
        const customer = pick("reviewer_name", "reviewer", "customer_name", "name", "author");
        const reviewText = pick("body", "review", "review_text", "content", "comment");
        if (!customer || !reviewText) return null;
        const ratingValue = Number(pick("rating", "stars", "score") || 5);
        const rating = Number.isFinite(ratingValue) ? Math.max(1, Math.min(5, Math.round(ratingValue))) : 5;
        const productTitle = pick("product_title", "product_name", "product");
        const productHandle = pick("product_handle", "handle");
        const productUrl = pick("product_url", "url");
        const title = pick("title", "review_title", "headline");
        let media = pick("picture_urls", "picture_url", "photo_url", "image_url", "media_url", "pictures");
        if (media.startsWith("[")) {
          try { const parsedMedia = JSON.parse(media); media = Array.isArray(parsedMedia) ? String(parsedMedia[0] ?? "") : media; } catch {}
        }
        media = media.split(/,\\s*/)[0].replace(/^"|"$/g, "");
        const video = pick("video_url");
        if (video) media = video;
        const mediaType = video ? "video" : media ? "image" : null;
        const rawDate = pick("created_at", "review_date", "date", "created");
        const parsedDate = rawDate ? new Date(rawDate) : new Date();
        const reviewDate = Number.isNaN(parsedDate.getTime()) ? today() : parsedDate.toISOString().slice(0, 10);
        const statusRaw = pick("status");
        const publishedRaw = statusRaw || pick("published", "is_published", "curated");
        const verifiedRaw = pick("verified", "verified_purchase", "is_verified", "verified_buyer");
        const externalId = pick("id", "review_id", "reviewid");
        const typeRaw = pick("review_type", "type").toLowerCase();
        const fingerprint = [customer, reviewText, reviewDate, rating, productHandle || productTitle].join("|");
        return {
          source: "judgeme_import",
          source_review_id: externalId || stableHash(fingerprint),
          review_type: typeRaw.includes("store") || typeRaw.includes("brand") || (!typeRaw && !productTitle && !productHandle && !productUrl) ? "brand" : "product",
          customer_name: customer.slice(0, 80),
          review_title: title.slice(0, 120) || null,
          review_text: reviewText.slice(0, 2500),
          rating,
          product_title: productTitle || null,
          product_handle: productHandle || null,
          product_url: productUrl || null,
          product_image_url: pick("product_image_url", "product_image") || null,
          media_url: media || null,
          media_type: mediaType,
          is_verified_purchase: truthy(verifiedRaw),
          is_published: truthy(publishedRaw),
          is_featured: false,
          review_date: reviewDate,
          sort_order: 0,
          created_by: userId,
          updated_by: userId,
        };
      }).filter(Boolean) as Record<string, any>[];
      if (!records.length) throw new Error("No valid review rows were found. Check that the CSV includes reviewer name and review body columns.");
      let inserted = 0;
      let duplicates = 0;
      for (let offset = 0; offset < records.length; offset += 200) {
        const batch = records.slice(offset, offset + 200);
        const ids = batch.map((row) => row.source_review_id).filter(Boolean);
        const existing = ids.length
          ? await supabase.from("tial_reviews").select("source_review_id").eq("source", "judgeme_import").in("source_review_id", ids)
          : { data: [], error: null };
        if (existing.error) throw existing.error;
        const known = new Set((existing.data ?? []).map((row: any) => row.source_review_id));
        const fresh = batch.filter((row) => !known.has(row.source_review_id));
        duplicates += batch.length - fresh.length;
        if (fresh.length) {
          const result = await supabase.from("tial_reviews").insert(fresh);
          if (result.error) throw result.error;
          inserted += fresh.length;
        }
      }
      setImportNotice("Imported " + inserted + " reviews. Skipped " + duplicates + " duplicates. Published status and verified status were carried over only when the CSV included those fields.");
      await onRefresh();
    } catch (error: any) {
      setImportNotice(error?.message || "Could not import this CSV file.");
    } finally {
      setImporting(false);
    }
  };

  const reset = () => {
    setEditingId(null);
    setDraft(freshDraft());
    setNotice("");
  };

  const save = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.customer_name.trim() || !draft.review_text.trim()) {
      setNotice("Customer name and review text are required.");
      return;
    }
    setSaving(true);
    setNotice("");
    const payload = {
      ...draft,
      customer_name: draft.customer_name.trim(),
      review_title: String(draft.review_title || "").trim() || null,
      review_text: draft.review_text.trim(),
      product_title: String(draft.product_title || "").trim() || null,
      product_handle: String(draft.product_handle || "").trim() || null,
      product_url: String(draft.product_url || "").trim() || null,
      product_image_url: String(draft.product_image_url || "").trim() || null,
      media_url: String(draft.media_url || "").trim() || null,
      media_type: draft.media_url ? draft.media_type : null,
      rating: Number(draft.rating),
      sort_order: Number(draft.sort_order) || 0,
      updated_by: userId,
      updated_at: new Date().toISOString(),
    };
    try {
      const result = editingId
        ? await supabase.from("tial_reviews").update(payload).eq("id", editingId)
        : await supabase.from("tial_reviews").insert({ ...payload, created_by: userId });
      if (result.error) throw result.error;
      reset();
      setNotice(editingId ? "Review updated." : "Review added.");
      await onRefresh();
    } catch (error: any) {
      setNotice(error?.message || "Could not save this review.");
    } finally {
      setSaving(false);
    }
  };

  const updateFlag = async (row: ReviewRow, field: "is_published" | "is_featured") => {
    setNotice("");
    const { error } = await supabase.from("tial_reviews").update({
      [field]: !row[field],
      updated_by: userId,
      updated_at: new Date().toISOString(),
    }).eq("id", row.id);
    if (error) setNotice(error.message);
    else await onRefresh();
  };

  const remove = async (row: ReviewRow) => {
    if (!window.confirm("Delete this review permanently?")) return;
    setDeleting(row.id);
    setNotice("");
    const { error } = await supabase.from("tial_reviews").delete().eq("id", row.id);
    if (error) setNotice(error.message);
    else {
      if (editingId === row.id) reset();
      setNotice("Review deleted.");
      await onRefresh();
    }
    setDeleting(null);
  };

  return (
    <div className="reviews-workspace">
      <section className="reviews-import">
        <div><span className="reviews-kicker">BRING YOUR EXISTING FEEDBACK</span><b>Import reviews from Judge.me</b><p>Upload a Judge.me CSV export to bring existing product and store reviews into this gallery. Duplicate review IDs are skipped.</p></div>
        <label className="reviews-import-button"><Upload size={14}/>{importing ? "Importing…" : "Choose CSV"}<input type="file" accept=".csv,text/csv" disabled={importing} onChange={(event) => { importCsv(event.target.files?.[0]); event.currentTarget.value = ""; }}/></label>
        {importNotice && <p className="reviews-import-notice" role="status">{importNotice}</p>}
      </section>

      <div className="reviews-summary">
        <div><small>All reviews</small><strong>{rows.length}</strong><span>Unlimited entries · no artificial cap</span></div>
        <div><small>Published</small><strong>{rows.filter((row) => row.is_published).length}</strong><span>Visible in the customer gallery</span></div>
        <div><small>Awaiting approval</small><strong>{rows.filter((row) => !row.is_published).length}</strong><span>Submissions and drafts</span></div>
      </div>

      <section className="reviews-editor">
        <div className="reviews-editor-head">
          <div><span className="reviews-kicker">REVIEW MANAGEMENT</span><h3>{editingId ? "Edit customer review" : "Add a customer review"}</h3><p>Manage product feedback and overall TIAL experiences.</p></div>
          {editingId ? <button className="reviews-secondary" type="button" onClick={reset}><X size={14}/> Cancel edit</button> : <span className="reviews-unlimited"><Plus size={13}/> Unlimited entries</span>}
        </div>
        <form onSubmit={save} className="reviews-form">
          <div className="reviews-form-grid">
            <label>Review category
              <select value={draft.review_type} onChange={(e) => set("review_type", e.target.value as Draft["review_type"])}>
                <option value="brand">TIAL brand experience</option><option value="product">Product review</option>
              </select>
            </label>
            <label>Customer name
              <input value={draft.customer_name} onChange={(e) => set("customer_name", e.target.value)} maxLength={80} required placeholder="Customer name"/>
            </label>
            <label>Review title
              <input value={String(draft.review_title || "")} onChange={(e) => set("review_title", e.target.value)} maxLength={120} placeholder="Optional headline"/>
            </label>
            <label>Star rating
              <select value={draft.rating} onChange={(e) => set("rating", Number(e.target.value))}>
                {[5,4,3,2,1].map((rating) => <option key={rating} value={rating}>{rating} / 5 stars</option>)}
              </select>
            </label>
            <label className="reviews-field-wide">Review text
              <textarea value={draft.review_text} onChange={(e) => set("review_text", e.target.value)} maxLength={2500} rows={4} required placeholder="Customer feedback…"/>
            </label>
            <label>Product name
              <input value={String(draft.product_title || "")} onChange={(e) => set("product_title", e.target.value)} placeholder="Optional product name"/>
            </label>
            <label>Product handle
              <input value={String(draft.product_handle || "")} onChange={(e) => set("product_handle", e.target.value)} placeholder="e.g. saumya"/>
            </label>
            <label>Product link
              <input type="url" value={String(draft.product_url || "")} onChange={(e) => set("product_url", e.target.value)} placeholder="https://tial.in/products/…"/>
            </label>
            <label>Product image URL
              <input type="url" value={String(draft.product_image_url || "")} onChange={(e) => set("product_image_url", e.target.value)} placeholder="Optional image URL"/>
            </label>
            <label>Customer photo / video URL
              <input type="url" value={String(draft.media_url || "")} onChange={(e) => set("media_url", e.target.value)} placeholder="Optional media URL"/>
            </label>
            <label>Media type
              <select value={draft.media_type || "image"} onChange={(e) => set("media_type", e.target.value as Draft["media_type"])}>
                <option value="image">Photo</option><option value="video">Video</option>
              </select>
            </label>
            <label>Review date
              <input type="date" value={draft.review_date} onChange={(e) => set("review_date", e.target.value)}/>
            </label>
            <label>Display order
              <input type="number" value={draft.sort_order} onChange={(e) => set("sort_order", Number(e.target.value))}/>
            </label>
          </div>
          <div className="reviews-checks">
            <label><input type="checkbox" checked={draft.is_verified_purchase} onChange={(e) => set("is_verified_purchase", e.target.checked)}/> Verified purchase</label>
            <label><input type="checkbox" checked={draft.is_published} onChange={(e) => set("is_published", e.target.checked)}/> Publish on website</label>
            <label><input type="checkbox" checked={draft.is_featured} onChange={(e) => set("is_featured", e.target.checked)}/> Feature near top of gallery</label>
          </div>
          <p className="reviews-hint">Only mark a review as a verified purchase after checking the customer's order. Customer-submitted reviews arrive unpublished for approval.</p>
          {notice && <div className="reviews-notice" role="status">{notice}</div>}
          <div className="reviews-form-actions">
            <button className="reviews-primary" type="submit" disabled={saving}>{saving ? "Saving…" : editingId ? "Save changes" : "Add review"}</button>
            {editingId && <button className="reviews-secondary" type="button" onClick={reset}>Cancel</button>}
          </div>
        </form>
      </section>

      <section className="reviews-list">
        <div className="reviews-list-head">
          <div><h3>All customer reviews</h3><p>Publish, edit, feature or remove any entry.</p></div>
          <div className="reviews-list-actions">
            <select aria-label="Filter reviews" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">All reviews</option><option value="published">Published</option><option value="pending">Pending</option><option value="product">Product reviews</option><option value="brand">TIAL reviews</option>
            </select>
            <button className="reviews-refresh" type="button" onClick={onRefresh} title="Refresh reviews"><RefreshCw size={15}/></button>
          </div>
        </div>
        {loading ? <div className="reviews-empty">Loading reviews…</div> : visible.length ? <div className="reviews-table-wrap"><table className="reviews-table"><thead><tr><th>CUSTOMER / REVIEW</th><th>TYPE</th><th>RATING</th><th>STATUS</th><th>ACTIONS</th></tr></thead><tbody>
          {visible.map((row) => <tr key={row.id}>
            <td><b>{row.customer_name}</b><span>{row.review_title || row.review_text}</span>{row.is_verified_purchase && <small className="reviews-verified"><Check size={11}/> Verified purchase</small>}</td>
            <td>{row.review_type === "product" ? row.product_title || "Product" : "TIAL experience"}</td>
            <td><span className="reviews-stars">{"★".repeat(row.rating)}{"☆".repeat(5-row.rating)}</span></td>
            <td><span className={row.is_published ? "reviews-status published" : "reviews-status pending"}>{row.is_published ? "Published" : "Pending"}</span>{row.is_featured && <small className="reviews-featured"><Star size={10}/> Featured</small>}</td>
            <td><div className="reviews-row-actions">
              <button type="button" onClick={() => edit(row)} title="Edit review"><Edit3 size={14}/></button>
              <button type="button" onClick={() => updateFlag(row, "is_published")} title={row.is_published ? "Unpublish review" : "Publish review"}>{row.is_published ? "Hide" : "Publish"}</button>
              <button type="button" onClick={() => updateFlag(row, "is_featured")} title={row.is_featured ? "Unfeature review" : "Feature review"}><Star size={13}/></button>
              <button type="button" onClick={() => remove(row)} title="Delete review" disabled={deleting === row.id}><Trash2 size={14}/></button>
            </div></td>
          </tr>)}
        </tbody></table></div> : <div className="reviews-empty">No reviews in this view yet. Add a review above or wait for customer submissions.</div>}
      </section>
    </div>
  );
}
