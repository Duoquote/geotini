package geotini

import (
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"testing"
)

// Rounding must not use a fused multiply-add (SPEC.md section 17). These
// values are ones where it changes the result: x * 10^p, rounded to a
// double, plus 0.49999999999999994 truncates to one integer, and the same
// sum without rounding the product truncates to the one below. q is the
// right integer, and the strings are the canonical encoder's, from the
// JavaScript package. On arm64, ppc64le, s390x and riscv64 they failed
// before the encoders converted their products explicitly.
var halfway = []struct {
	x                float64
	prec             int
	q                int64
	point, line, sum string
}{
	{48.05, 1, 481, "4CB28gE", "4iAb28gEE4IAK7g", "4iEb28gEE4IAK7gSBLQ2g"},
	{26.549999999999997, 1, 266, "4CB28Tw", "4iAb28TwJwQAXBA", "4iEb28TwJwQAXBAiHuwuw"},
	{107.13499999999999, 2, 10714, "4EBZZLVc", "4kAbZZLVcAGcgCABjzTA", "4kEbZZLVcAGcgCABjzTAc3BrEQ"},
	{99.38499999999999, 2, 9939, "4EBZZK9O", "4kAbZZK9OAGcgCABjlNA", "4kEbZZK9OAGcgCABjlNAnMhahw"},
	{-47.841499999999996, 3, -47842, "4GBHUx2wu", "4mAbHUx2wuAEv0ABAB8_EcA", "4mEbHUx2wuAEv0ABAB8_EcA25dkkw"},
	{-137.67849999999999, 3, -137679, "4GBHUxg1B", "4mAbHUxg1BAEv0ABAAfPngu", "4mEbHUxg1BAEv0ABAAfPngugd7F5Q"},
	{40.84195, 4, 408420, "4IB4-yB8IE", "4oAb4-yB8IEAGG4gAAQAXD2x4o", "4oEb4-yB8IEAGG4gAAQAXD2x4ooW37dg"},
	{58.152649999999994, 4, 581527, "4IB4-yCbvbA", "4oAb4-yCbvbADDcQAAIAFw_y0Z", "4oEb4-yCbvbADDcQAAIAFw_y0ZNRMrkw"},
	{5.765264999999999, 5, 576527, "Cxl1A3muP", "I2xl1A3muPAIOGoAAAQGGn5gd4", "4qEbYy6gbzXHgEHDUAAAIDDT8wO8cNhFbQ"},
	{-117.25986499999999, 5, -11725987, "Cxl1AIrLd", "I2xl1AIrLdAIOGoAAAQAMNP7KMxg", "4qEbYy6gEVlugEHDUAAAIAGGn9lGYwV3dMkg"},
	{33.0035355, 6, 33003536, "GOThwDwVuQ", "M2OThwDwVuQAJvoSAAAAQA9CP-YD_Y", "4sEbHJw4B4K3IAE30JAAAAIAehH_MB_sLbhHTw"},
	{166.94234649999999, 6, 166942347, "GOThwLI_gFA", "M2OThwLI_gFAE30JAAAAIAD0I_1aKno", "4sEbHJw4FkfwCgCb6EgAAAEAB6Ef6tFT0RDGqpw"},
	{-107.76872094999999, 7, -1077687210, "w9KzUgMW5rVY", "sb6VmpAYtzWqwBY2JaAAAAAgAWJZ_4Z1T_", "4uEb6VmpAYtzWqwBY2JaAAAAAgAWJZ_4Z1T_DLZGqA"},
	{-114.60465844999999, 7, -1146046585, "w9KzUgMGmmIc", "sb6VmpAYNNMQ4BY2JaAAAAAgALEs_vSHkIA", "4uEb6VmpAYNNMQ4BY2JaAAAAAgALEs_vSHkIA6NBuuw"},
}

func TestHalfwayRounding(t *testing.T) {
	for _, c := range halfway {
		want := float64(c.q) / pow10[c.prec]
		size := Options{Precision: c.prec, Favor: FavorSize}
		if p, err := Encode(Point{Coordinates: Position{c.x, 0}}, size); err != nil || p != c.point {
			t.Errorf("Point %v at %d: %q (%v), want %q", c.x, c.prec, p, err, c.point)
		}
		line := [][2]float64{{0, c.x}, {0.5, c.x}, {0, 0}, {0, c.x}}
		if s, err := EncodeLine(line, size); err != nil || s != c.line {
			t.Errorf("line %v at %d: %q (%v), want %q", c.x, c.prec, s, err, c.line)
		}
		size.Checksum = ChecksumFull
		if s, err := EncodeLine(line, size); err != nil || s != c.sum {
			t.Errorf("line with the full check %v at %d: %q (%v), want %q", c.x, c.prec, s, err, c.sum)
		}
		// Every encoder, through every path the fast ones take, rounds the
		// same way.
		for _, f := range []Favor{FavorDefault, FavorSpeed, FavorSize} {
			for _, check := range []Checksum{ChecksumNone, ChecksumShort, ChecksumFull} {
				opts := Options{Precision: c.prec, Favor: f, Checksum: check}
				p, err := Encode(Point{Coordinates: Position{c.x, 0}}, opts)
				if err != nil {
					t.Fatal(err)
				}
				if g, err := Decode(p); err != nil || g.(Point).Coordinates[0] != want {
					t.Errorf("Point %v at %d, %+v: %q decodes to %v (%v), want %v", c.x, c.prec, opts, p, g, err, want)
				}
				s, err := EncodeLine(line, opts)
				if err != nil {
					t.Fatal(err)
				}
				if got, err := DecodeLine(s); err != nil || got[0][1] != want || got[3][1] != want {
					t.Errorf("line %v at %d, %+v: %q decodes to %v (%v), want %v", c.x, c.prec, opts, s, got, err, want)
				}
			}
		}
	}
}

// fusedOp matches the fused multiply-add instructions of arm64, ppc64le,
// s390x, riscv64 and amd64 (GOAMD64=v3) in `go build -gcflags=-S` output.
var fusedOp = regexp.MustCompile(`\s(F(N?M(ADD|SUB))[SD]?|VFN?M(ADD|SUB)[0-9]*S[SD])\s`)

// TestNoFusedMultiplyAdd compiles the package for each architecture where
// Go fuses a multiply and an add, and checks no fused instruction is left.
// It first checks that the pattern does catch one, in a function that
// fuses.
func TestNoFusedMultiplyAdd(t *testing.T) {
	if testing.Short() {
		t.Skip("cross-compiles the package for five architectures")
	}
	goTool, err := exec.LookPath("go")
	if err != nil {
		t.Skip("no go command")
	}
	probe := t.TempDir()
	files := map[string]string{
		"go.mod":   "module probe\n\ngo 1.22\n",
		"probe.go": "package probe\n\nfunc F(x, y, z float64) float64 { return x*y + z }\n",
	}
	for name, src := range files {
		if err := os.WriteFile(filepath.Join(probe, name), []byte(src), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	targets := []struct{ arch, env string }{
		{"arm64", ""}, {"ppc64le", ""}, {"s390x", ""}, {"riscv64", ""}, {"amd64", "GOAMD64=v3"},
	}
	asm := func(dir, arch, extra string) string {
		cmd := exec.Command(goTool, "build", "-gcflags=-S", ".")
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GOOS=linux", "GOARCH="+arch, "CGO_ENABLED=0", "GOFLAGS=")
		if extra != "" {
			cmd.Env = append(cmd.Env, extra)
		}
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("go build for %s: %v\n%s", arch, err, out)
		}
		return string(out)
	}
	for _, tg := range targets {
		if !fusedOp.MatchString(asm(probe, tg.arch, tg.env)) {
			// Every Go version fuses on arm64, so a miss there means the
			// pattern is wrong. Elsewhere it can be this compiler: Go 1.22
			// doesn't fuse on amd64 even with GOAMD64=v3, and then there's
			// nothing to find.
			if tg.arch == "arm64" {
				t.Fatalf("arm64: the pattern misses the fused instruction in x*y + z")
			}
			t.Logf("%s %s: this compiler doesn't fuse x*y + z, nothing to check", tg.arch, tg.env)
			continue
		}
		if m := fusedOp.FindAllString(asm(".", tg.arch, tg.env), -1); len(m) > 0 {
			t.Errorf("%s %s: %d fused multiply-add instructions: %v", tg.arch, tg.env, len(m), m)
		}
	}
}
