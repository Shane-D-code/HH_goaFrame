"use client";

import { SHARE_CAPTION, X_INTENT_URL } from "@/lib/constants";

interface ShareButtonsProps {
  caption?: string;
  disabled?: boolean;
}

export default function ShareButtons({ caption = SHARE_CAPTION, disabled }: ShareButtonsProps) {
  const handleShare = () => {
    const url = `${X_INTENT_URL}?text=${encodeURIComponent(caption)}`;
    window.open(url, "_blank", "noopener,noreferrer,width=600,height=520");
  };

  return (
    <button type="button" className="btn btn--dark btn--lg" onClick={handleShare} disabled={disabled}>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
        <path
          d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"
          fill="currentColor"
        />
      </svg>
      SHARE ON X
    </button>
  );
}
