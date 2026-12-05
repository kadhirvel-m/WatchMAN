package engine

import (
	"strings"

	"github.com/watchman/notifier/internal/contracts"
)

// Drill prefixes (gateway alerting.go uses the same strings).
const (
	DrillPrefixEn = "DRILL: "
	DrillPrefixTa = "பயிற்சி: "
)

// prepareDrill applies the drill rules (contract v1.2.1, alert.raise
// flags.drill): no voice calls and no WatchMAN support desk unless
// WM_DRILL_PAGE_SUPPORT=true. Escalation levels the gateway sent are kept.
func prepareDrill(a *contracts.AlertRaise, pageSupport bool) {
	out := a.Recipients[:0:0]
	for _, r := range a.Recipients {
		if r.Channel == "voice" || (r.Support && !pageSupport) {
			continue
		}
		out = append(out, r)
	}
	a.Recipients = out
	a.Title.En, a.Title.Ta = drillTitle(a.Title.En, "en"), drillTitle(a.Title.Ta, "ta")
}

// drillTitle prefixes DRILL / பயிற்சி once.
func drillTitle(title, locale string) string {
	if strings.HasPrefix(title, DrillPrefixEn) || strings.HasPrefix(title, DrillPrefixTa) {
		return title
	}
	if locale == "ta" {
		return DrillPrefixTa + title
	}
	return DrillPrefixEn + title
}

func withoutVoice(chain []string) []string {
	out := chain[:0:0]
	for _, c := range chain {
		if c != "voice" {
			out = append(out, c)
		}
	}
	return out
}
