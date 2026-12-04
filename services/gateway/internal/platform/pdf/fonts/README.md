# Embedded fonts

`NotoSansTamil-Regular.ttf` and `NotoSansTamil-Bold.ttf` (unhinted builds from
https://github.com/notofonts/tamil) are embedded with `go:embed` so generated
PDFs (evidence packs, certificates, invoices) can show Tamil. They are licensed
under the SIL Open Font License 1.1 — see `OFL.txt`, which must ship with the
fonts. The fonts are embedded unmodified (no subsetting, no renaming).
