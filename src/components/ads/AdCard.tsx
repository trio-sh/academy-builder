import { useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { X } from "lucide-react";
import "@/components/ads/ads.css";
import { isInternalAdLink, isSafeAdImage, isSafeAdLink } from "@/lib/ads/link";
import type { AdRecord } from "@/lib/ads/select";

export type AdLook = Pick<AdRecord, "headline" | "line" | "button_label" | "link" | "image_url" | "image_alt">;

export const AD_LABEL = "From The 3rd Academy";

/**
 * One ad as a visitor sees it: a small label saying whose it is, a short headline, one line, a button, and an optional small picture. The same card is used inline, in the pop-up, and in the
 * administrator's preview, so what is previewed is what is shown. An internal link stays in the site; an https link opens in a new tab with rel="noopener". A link that is not safe
 * renders no button at all (the card is not clickable) rather than a wrong one.
 */
export function AdCard({ ad, onClick, onClose, variant = "inline", testId }: { ad: AdLook; onClick?: () => void; onClose?: () => void; variant?: "inline" | "popup"; testId?: string }) {
  const [imageFailed, setImageFailed] = useState(false);
  const safe = isSafeAdLink(ad.link);
  const showImage = !!ad.image_url && isSafeAdImage(ad.image_url) && !imageFailed && !!ad.image_alt;
  const button = "inline-flex shrink-0 items-center border-2 border-vermilion bg-vermilion/15 px-4 py-2 text-sm font-semibold text-foreground no-underline hover:bg-vermilion/25 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
  const style: CSSProperties | undefined = variant === "popup" ? { background: "hsl(var(--background))" } : undefined;
  return (
    <article className={`t3a-ad-card relative flex border-2 border-vermilion bg-background/90 p-3 ${variant === "popup" ? "flex-col gap-2 shadow-[6px_6px_0_rgba(29,24,21,0.25)]" : "flex-col gap-2 sm:flex-row sm:items-center sm:gap-4"}`} style={style} data-testid={testId ?? "ad-card"} data-ad-id={(ad as Partial<AdRecord>).ad_id}>
      {showImage && <img src={ad.image_url!} alt={ad.image_alt!} width={56} height={56} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setImageFailed(true)} className="hidden h-14 w-14 shrink-0 border border-foreground/25 object-cover sm:block" />}
      <div className="min-w-0 flex-1">
        <div className="mono-label text-[10px] tracking-[0.18em] text-foreground/60">{AD_LABEL}</div>
        <h3 className="display-serif mt-0.5 truncate text-lg leading-snug" data-testid="ad-headline">{ad.headline}</h3>
        <p className="t3a-ad-clamp text-sm leading-snug text-foreground/80" data-testid="ad-line">{ad.line}</p>
      </div>
      {safe && (isInternalAdLink(ad.link)
        ? <Link to={ad.link} onClick={onClick} className={button} data-testid="ad-button">{ad.button_label}</Link>
        : <a href={ad.link} target="_blank" rel="noopener noreferrer" onClick={onClick} className={button} data-testid="ad-button">{ad.button_label}</a>)}
      {onClose && <button type="button" onClick={onClose} aria-label="Close this message" className="absolute right-1 top-1 inline-flex h-7 w-7 items-center justify-center text-foreground/70 hover:bg-foreground/10 focus-visible:outline focus-visible:outline-2" data-testid="ad-close"><X className="h-4 w-4" aria-hidden="true" /></button>}
    </article>
  );
}
