// Command openapi-gen writes contracts/openapi.yaml.
package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/watchman/gateway/internal/openapi"
)

func main() {
	out := flag.String("o", "../../contracts/openapi.yaml", "output file")
	flag.Parse()
	b, err := openapi.YAML()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	if err := os.WriteFile(*out, b, 0o644); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println("wrote", *out)
}
