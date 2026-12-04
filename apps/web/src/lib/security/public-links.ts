/**
 * Short public links the gateway issues (services/gateway/internal/app: `publicURL(...)`) mapped to the pages that
 * render them. WM_PUBLIC_BASE_URL is the web app's origin in production, so these paths arrive here first:
 *   /p/<token>      shipment proof (WhatsApp template wm_shipment_proof_v1) -> /proof/<token>
 *   /l/<token>      time-boxed live share                                   -> /share/<token>
 *   /verify/<sha>   evidence / certificate verify URL printed in PDFs        -> /verify?h=<sha>
 *   /privacy/<code> DPDP signage QR codes printed before v1.2.2              -> /privacy-request/<code>
 * The /privacy/<code> rule only matches the 16-character base32 intake codes so the console's /privacy pages
 * are untouched. Kept in a plain module so next.config.ts and the unit test share it.
 */
export const PUBLIC_LINK_REDIRECTS = [
  { source: '/p/:token([A-Za-z0-9._~-]{8,512})', destination: '/proof/:token' },
  { source: '/l/:token([A-Za-z0-9._~-]{8,512})', destination: '/share/:token' },
  { source: '/verify/:sha([0-9a-fA-F]{64})', destination: '/verify?h=:sha' },
  { source: '/privacy/:code([a-z2-7]{16})', destination: '/privacy-request/:code' },
] as const;
