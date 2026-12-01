package contracts

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"
)

func TestEmbeddedSchemasMatchRepo(t *testing.T) {
	repo := filepath.Join("..", "..", "..", "..", "contracts", "schemas")
	entries, err := os.ReadDir(repo)
	if err != nil {
		t.Skip("repository contracts not available")
	}
	for _, e := range entries {
		want, _ := os.ReadFile(filepath.Join(repo, e.Name()))
		got, err := os.ReadFile(filepath.Join("schemas", e.Name()))
		if err != nil || !bytes.Equal(want, got) {
			t.Errorf("%s differs from contracts/schemas (make sync-contracts)", e.Name())
		}
	}
	if len(Names()) < 13 {
		t.Fatal("schemas not loaded")
	}
}
