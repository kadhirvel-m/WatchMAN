# 10 — Legal, Compliance & Company Setup

*Not legal advice. Have a CA and lawyer confirm. Items marked [K-verify] need checking.*

## Company setup (founder must register)
| Step | Notes | Cost (approx) |
|---|---|---|
| **Private Limited Company** (recommended over LLP; needed for VC, ESOPs, DPIIT) | SPICe+ on MCA; 1 founder needs a 2nd director/shareholder (family member OK) | ₹8–20k via CA |
| PAN, TAN, GST registration | GST needed for B2B invoicing (18% on SaaS) | incl. |
| Bank account, payment gateway / UPI AutoPay (Razorpay/Cashfree) | | — |
| **DPIIT Startup India recognition** | Tax benefits, Seed Fund eligibility | free |
| **StartupTN** registration; apply for **TANSEED** | Grant/equity-free support for TN startups [K-verify current amount] | free |
| Startup India Seed Fund Scheme | Grant for proof-of-concept via incubators [K-verify] | free |
| Trademark "WatchMAN" | Classes 9 (software), 42 (SaaS), 45 (security services). **Search first: "Watchman" is a common word and may already be registered. Consider "WatchMAN AI" or a stylised logo mark.** | ₹4.5k per class (startup rate) + attorney |
| Domain + Google Workspace | watchman-ai.in / similar | ₹5–10k/yr |
| Shops & Establishments registration (TN) | For the office | small |
| MSME / Udyam registration | Payment protection (45-day rule) | free |

## Data protection (DPDP Act 2023 + Rules notified Nov 2025)
- **Roles:** the shop or logistics company = **Data Fiduciary**; WatchMAN = **Data Processor** → sign a Data Processing Agreement with every customer.
- **Timeline:** most notice and consent duties apply from **~13 May 2027**; build for them now. Penalties up to ₹250 Cr.
- **Customers in view:** notice via bilingual signage ("CCTV with AI analysis in operation, purpose: security & loss prevention, contact: …"). No customer face recognition.
- **Staff:** monitoring for security and loss prevention can use the employment / legitimate-use grounds, but **face attendance uses explicit written consent** (founder decision), with a non-face alternative (manual/PIN) for staff who refuse.
- **Retention:** enforced by tier (30/90/365 days); full recordings stay on the customer's DVR.
- **Rights:** export/delete tools in the dashboard; grievance contact.
- **Security:** encryption, access logs, India-only hosting; breach notification to the Data Protection Board and affected people, plus **CERT-In within 6 hours**.

## CCTV rules
- MeitY's CCTV security requirements (STQC certification) were notified in Apr 2024; enforcement reported from **1 Apr 2026** [K-verify]. This applies to **cameras sold**, not to software. Recommend only certified cameras (Prama, CP Plus, Sparsh, Matrix lead certified models) when adding counter or number-plate cameras. Existing Hikvision/Dahua installs can stay.
- Police advisories for jewellers (Ahmedabad, Hyderabad, Jammu, Karnataka, Odisha, etc.) encourage CCTV and backup, which is a sales argument.

## Customer contract essentials
- Service description: **assistive monitoring tool; does not guarantee prevention of theft or loss**.
- Liability cap: 12 months of fees; no consequential damages.
- SLA: uptime of WatchMAN systems; remedy = service credit (incl. "missed verified incident → 1 free month").
- Customer responsibilities: power, internet, DVR health, signage, staff consent.
- Port-forward option: signed risk acknowledgement.
- Data Processing Agreement (DPDP).
- Term, auto-renewal, payment (UPI AutoPay / e-NACH), GST, TDS (194J).
- Insurance for WatchMAN: professional indemnity / errors & omissions + cyber policy once there are 20+ customers.

## Technology licences
- No AGPL/GPL models in the product (Ultralytics YOLO, YOLOv7/v9). No non-commercial weights (YOLO-NAS, InsightFace).
- Keep a `THIRD_PARTY_LICENSES.md` in the repo.
