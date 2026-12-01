# WatchMAN

**AI video analytics for Indian jewellery shops and logistics companies. It runs on the CCTV cameras customers already have, processes video centrally in the WatchMAN office, and sends alerts on WhatsApp.**

> Status: planning complete (Dec 2026). Next step is scaffolding the MVP code after the founder approves the plan.
> HQ: Tamil Nadu. Founder: solo, full-time, software, AI/CV and sales background. Budget: ₹10–50 lakh for the first 12 months.

## The idea in one paragraph

Most Indian jewellery shops and logistics companies already have CCTV, but nobody watches it until something goes wrong. WatchMAN connects to the shop's existing DVR or NVR (no AI box at the customer site) and analyses the video on GPU servers in the WatchMAN office. It sends **verified alerts with a 10-second clip on WhatsApp, in Tamil and English**: a masked person at the door, a tray out too long, a customer left alone with jewellery, a truck stuck at the dock, smoke in the godown, or a parcel needed for a damage claim. The first two customers are the founder's own jewellery shop and logistics company.

## Read in this order

| # | Document | What it answers |
|---|----------|-----------------|
| 0 | [docs/00-executive-summary.md](docs/00-executive-summary.md) | The whole plan on 2 pages |
| 1 | [docs/01-decisions-log.md](docs/01-decisions-log.md) | Every question asked and the founder's answer |
| 2 | [docs/02-market-and-competitors.md](docs/02-market-and-competitors.md) | Who exists globally and in India, how many serve jewellery and logistics, and what they can and cannot do |
| 3 | [docs/03-swot-and-strategy.md](docs/03-swot-and-strategy.md) | SWOT, five-forces analysis, positioning, moat |
| 4 | [docs/04-business-model-and-pricing.md](docs/04-business-model-and-pricing.md) | RaaS vs SaaS vs pay-per-use, final prices in INR, unit economics, 3-year model |
| 5 | [docs/05-architecture.md](docs/05-architecture.md) | How it works with central processing in the office: connection options, servers, software stack |
| 6 | [docs/06-hardware-bom.md](docs/06-hardware-bom.md) | What to buy for the WatchMAN office and what each customer needs |
| 7 | [docs/07-product-spec-mvp.md](docs/07-product-spec-mvp.md) | Every MVP feature (jewellery and logistics), with acceptance criteria |
| 8 | [docs/08-roadmap.md](docs/08-roadmap.md) | 90-day pilot plan, 12-month plan, 3-year vision |
| 9 | [docs/09-go-to-market.md](docs/09-go-to-market.md) | Selling in Tamil Nadu: direct, dealers, associations, insurers |
| 10 | [docs/10-legal-compliance.md](docs/10-legal-compliance.md) | Company registration, DPDP Act, CCTV rules, contracts, trademark |
| 11 | [docs/11-budget-and-financials.md](docs/11-budget-and-financials.md) | 12-month budget, revenue scenarios |
| 12 | [docs/12-risks.md](docs/12-risks.md) | Risk register with mitigations |
| 13 | [docs/13-open-questions.md](docs/13-open-questions.md) | What is still undecided |

### Research appendix (about 38,000 words with sources)

- [01 Global landscape](docs/research/01-global-landscape.md): about 45 companies, market size, global pricing
- [02 India landscape](docs/research/02-india-landscape.md): 33 Indian players, INR pricing, regulation, go-to-market realities
- [03 Jewellery vertical](docs/research/03-jewellery-vertical.md): every jewellery-focused vendor, theft patterns, 20 use cases
- [04 Logistics vertical](docs/research/04-logistics-vertical.md): about 75 companies, 18 use cases, sizing
- [05 Technology and hardware](docs/research/05-technology-hardware.md): architecture, INR parts list, model licences, unit economics
- [06 Business models](docs/research/06-business-models.md): RaaS / SaaS / usage / outcome comparison

> Research note: figures tagged *[Est]* are estimates, and *[K-verify]* means "from prior knowledge, verify before using publicly". Several vendor sites were blocked during research. Treat competitor pricing as indicative.
