package geotini

import (
	"encoding/json"
	"sync"
	"testing"
)

// The encoder and decoder keep their state in sync.Pools; running the
// vectors from many goroutines at once must give the same results.
func TestConcurrent(t *testing.T) {
	type job struct {
		encode func() (string, error)
		want   string
	}
	var jobs []job
	for _, c := range loadVectors[encodeCase](t, "encode.json") {
		opts := c.Options.options(t)
		if c.Kind == "line" {
			var pts []Position
			if err := json.Unmarshal(c.Input, &pts); err != nil {
				t.Fatal(err)
			}
			jobs = append(jobs, job{func() (string, error) { return EncodeLinePositions(pts, opts) }, c.String})
			continue
		}
		g, err := UnmarshalGeometry(c.Input)
		if err != nil {
			t.Fatal(err)
		}
		jobs = append(jobs, job{func() (string, error) { return Encode(g, opts) }, c.String})
	}
	type dj struct {
		s    string
		want Geometry
	}
	var decs []dj
	for _, c := range loadVectors[decodeCase](t, "decode.json") {
		if c.Kind == "geometry" {
			g, err := UnmarshalGeometry(c.Geometry)
			if err != nil {
				t.Fatal(err)
			}
			decs = append(decs, dj{c.String, g})
		}
	}
	var wg sync.WaitGroup
	errs := make(chan string, 16)
	for w := 0; w < 8; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := w; i < len(jobs); i += 3 {
				if got, err := jobs[i].encode(); err != nil || got != jobs[i].want {
					errs <- "encode " + jobs[i].want
					return
				}
			}
			for i := w; i < len(decs); i += 3 {
				if got, err := Decode(decs[i].s); err != nil || !sameGeometry(got, decs[i].want) {
					errs <- "decode " + decs[i].s
					return
				}
			}
		}(w)
	}
	wg.Wait()
	close(errs)
	for s := range errs {
		t.Errorf("concurrent run differs: %s", s)
	}
}
