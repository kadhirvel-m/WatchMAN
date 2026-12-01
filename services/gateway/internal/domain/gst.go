package domain

import (
	"fmt"
	"regexp"
)

// GSTRateBps is India GST on SaaS (SAC 998314/998315): 18%.
const GSTRateBps = 1800

// TaxBreakdown is the GST split for an invoice. All amounts are integer paise.
type TaxBreakdown struct {
	TaxableValuePaise int64  `json:"taxable_value_paise"`
	CGSTPaise         int64  `json:"cgst_paise"`
	SGSTPaise         int64  `json:"sgst_paise"`
	IGSTPaise         int64  `json:"igst_paise"`
	TotalTaxPaise     int64  `json:"total_tax_paise"`
	TotalPaise        int64  `json:"total_paise"`
	SupplyType        string `json:"supply_type"` // intra_state | inter_state
	PlaceOfSupply     string `json:"place_of_supply"`
}

var stateCodeRe = regexp.MustCompile(`^[0-9]{2}$`)

// ComputeGST splits 18% GST: CGST 9% + SGST 9% when supplier and recipient
// state codes match (intra-state), otherwise IGST 18%. Rounding matches
// wm.recompute_invoice() in supabase/migrations exactly: tax = round(18%),
// intra-state halves are round(tax/2) each (CGST == SGST, DB constraint
// invoices_cgst_eq_sgst), so intra-state total tax may differ by 1 paisa.
func ComputeGST(taxablePaise int64, supplierState, recipientState string) (TaxBreakdown, error) {
	if taxablePaise < 0 {
		return TaxBreakdown{}, fmt.Errorf("taxable value must be >= 0")
	}
	if !stateCodeRe.MatchString(supplierState) {
		return TaxBreakdown{}, fmt.Errorf("invalid supplier state code %q", supplierState)
	}
	if recipientState == "" {
		recipientState = supplierState // unregistered B2C: place of supply = supplier location for online services
	}
	if !stateCodeRe.MatchString(recipientState) {
		return TaxBreakdown{}, fmt.Errorf("invalid recipient state code %q", recipientState)
	}
	tax := (taxablePaise*GSTRateBps + 5000) / 10000
	b := TaxBreakdown{TaxableValuePaise: taxablePaise, TotalTaxPaise: tax, TotalPaise: taxablePaise + tax, PlaceOfSupply: recipientState}
	if supplierState == recipientState {
		b.SupplyType = "intra_state"
		half := (tax + 1) / 2 // round(tax/2.0) half-up
		b.SGSTPaise, b.CGSTPaise = half, half
		b.TotalTaxPaise = 2 * half
		b.TotalPaise = taxablePaise + 2*half
	} else {
		b.SupplyType = "inter_state"
		b.IGSTPaise = tax
	}
	return b, nil
}

// StateFromGSTIN returns the 2-digit state code from a GSTIN.
func StateFromGSTIN(gstin string) string {
	if len(gstin) >= 2 && stateCodeRe.MatchString(gstin[:2]) {
		return gstin[:2]
	}
	return ""
}

// GSTINValid validates the GSTIN format and its mod-36 checksum.
func GSTINValid(g string) bool {
	if !regexp.MustCompile(`^[0-3][0-9][A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$`).MatchString(g) {
		return false
	}
	const cs = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
	sum := 0
	for i := 0; i < 14; i++ {
		v := indexByte(cs, g[i])
		f := 1
		if i%2 == 1 {
			f = 2
		}
		p := v * f
		sum += p/36 + p%36
	}
	check := (36 - sum%36) % 36
	return cs[check] == g[14]
}

func indexByte(s string, c byte) int {
	for i := 0; i < len(s); i++ {
		if s[i] == c {
			return i
		}
	}
	return -1
}
