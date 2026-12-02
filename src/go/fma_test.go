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
// sum without rounding the product truncates to the one below. The strings
// are the JavaScript encoder's. On arm64, ppc64le, s390x and riscv64 they
// failed before quantize converted its products explicitly.
var halfway = []struct {
	x                float64
	prec             int
	point, line, sum string
}{
	{48.05, 1, "4CBj3Ww", "4iAbj3WwAE6CAMjo", "4iEbj3WwAE6CAMjoMFinXA"},
	{26.549999999999997, 1, "4CBj3QC", "4iAbj3QCAE6CAZPw", "4iEbj3QCAE6CAZPwpWxCpA"},
	{107.13499999999999, 2, "4EBjKOBU", "4kAbjKOBUAGcgCABjzTA", "4kEbjKOBUAGcgCABjzTA-hqabw"},
	{99.38499999999999, 2, "4EBjKNpG", "4kAbjKNpGAGcgCABjlNA", "4kEbjKNpGAGcgCABjlNAlc1hHw"},
	{-47.841499999999996, 3, "4GBqBvgQ-", "4mAbqBvgQ-AEv0ABAB8_EcA", "4mEbqBvgQ-AEv0ABAB8_EcA09CdEg"},
	{-137.67849999999999, 3, "4GBqBvKVR", "4mAbqBvKVRAEv0ABAAfPngu", "4mEbqBvKVRAEv0ABAAfPnguhlYC3w"},
	{40.84195, 4, "4IBkiL9WIRg", "4oAbkiL9WIRgDDcQAAIALh7Y8U", "4oEbkiL9WIRgDDcQAAIALh7Y8UWfoAKQ"},
	{58.152649999999994, 4, "4IBkiL9rQrA", "4oAbkiL9rQrADDcQAAIAFw_y0Z", "4oEbkiL9rQrADDcQAAIAFw_y0Z26NL3Q"},
	{5.765264999999999, 5, "Cxl1A3muP", "I2xl1A3muPAHAY1AAAAEAI0-wOgg", "4qEbYy6gbzXHgEthqAAACFhp9mB09a7opA"},
	{-117.25986499999999, 5, "Cxl1AIrLd", "I2xl1AIrLdAHjDUAAAEABDT9lGZI", "4qEbYy6gEVlugDxhqAAACAAhp-yjMkjGP46w"},
	{33.0035355, 6, "GOThwDwVuQ", "M2OThwDwVuQAIgdCQAAAIEADQj-YD76g", "4sEbHJw4B4K3IAGMPQkAAAACIehH_eYD4vHoj5Q"},
	{166.94234649999999, 6, "GOThwLI_gFA", "N2OThwLI_gFAEh6EgAAAAQADQj_Voqnu", "4sE7HJw4FkfwCgCQ9CQAAAAIABoR_q0VT3qD1ESQ"},
	{-107.76872094999999, 7, "wylsW_1R5-lU", "sblLYt_qjz9KoBQDiWgAAADAgADEs_wzqmAU", "4uEblLYt_qjz9KoBjmJaAAAAAgBmJZ_eGdU-UF_t8Q"},
	{-114.60465844999999, 7, "wylsW_031Ew4", "sblLYt_pvqJhwCgHEtAAAAGBAAGJZ_6Q8sQ4", "4uEblLYt_pvqJhwDHMS0AAAABABmJZ_npDyDAoVZQ7A"},
}

func TestHalfwayRounding(t *testing.T) {
	for _, c := range halfway {
		p, err := Encode(Point{Coordinates: Position{c.x, 0}}, Options{Precision: c.prec})
		if err != nil || p != c.point {
			t.Errorf("Point %v at %d: %q (%v), want %q", c.x, c.prec, p, err, c.point)
		}
		line := [][2]float64{{0, c.x}, {0.5, c.x}, {0, 0}, {0, c.x}}
		if s, err := EncodeLine(line, Options{Precision: c.prec}); err != nil || s != c.line {
			t.Errorf("line %v at %d: %q (%v), want %q", c.x, c.prec, s, err, c.line)
		}
		// With a checksum the line goes through the geometry path.
		if s, err := EncodeLine(line, Options{Precision: c.prec, Checksum: true}); err != nil || s != c.sum {
			t.Errorf("checksummed line %v at %d: %q (%v), want %q", c.x, c.prec, s, err, c.sum)
		}
		got, err := DecodeLine(c.line)
		if want := quantized(c.x, c.prec); err != nil || got[0][1] != want {
			t.Errorf("decode %q: %v (%v), want %v", c.line, got, err, want)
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
