package runtime

import (
	"os"
	"path/filepath"
	"testing"
)

func TestIncusEdgeRecordRoundTrip(t *testing.T) {
	r := &IncusRuntime{
		secretsBase: t.TempDir(),
		metaFile:    t.TempDir(),
	}
	want := map[string]edgeRecord{
		"instance-1": {
			Routes: []edgeRouteRec{
				{Label: "web", OriginPort: 31001, Hosts: []string{"app.example.test"}},
				{Label: "api", OriginPort: 31002, Hosts: []string{"api.example.test"}},
			},
		},
	}
	if err := r.saveEdge(want); err != nil {
		t.Fatalf("saveEdge() error = %v", err)
	}
	got := r.loadEdge()
	if len(got) != 1 || len(got["instance-1"].Routes) != 2 {
		t.Fatalf("loadEdge() = %#v, want two persisted routes", got)
	}
	if got["instance-1"].Routes[1].OriginPort != 31002 {
		t.Fatalf("second route port = %d, want 31002", got["instance-1"].Routes[1].OriginPort)
	}
}

func TestIncusSetRoutesRejectsUnknownInstance(t *testing.T) {
	r := &IncusRuntime{
		secretsBase: t.TempDir(),
		metaFile:    t.TempDir(),
	}
	err := r.SetRoutes("missing-instance", []EdgeRoute{{Label: "web", OriginPort: 31000}})
	if err == nil {
		t.Fatal("SetRoutes() unexpectedly accepted an instance without local metadata")
	}
	if _, statErr := os.Stat(r.edgeFile()); !os.IsNotExist(statErr) {
		t.Fatalf("route file was mutated for an unknown instance: stat error = %v", statErr)
	}
}

func TestIncusSetRoutesFailsClosedWithoutCaddy(t *testing.T) {
	r := &IncusRuntime{
		secretsBase: t.TempDir(),
		metaFile:    t.TempDir(),
	}
	if err := r.writeMeta("instance-1", incusMeta{Hostname: "app.example.test"}); err != nil {
		t.Fatalf("writeMeta() error = %v", err)
	}
	t.Setenv("PATH", t.TempDir())
	err := r.SetRoutes("instance-1", []EdgeRoute{{Label: "web", OriginPort: 31000}})
	if err == nil {
		t.Fatal("SetRoutes() reported success without an installed Caddy edge proxy")
	}
	if _, statErr := os.Stat(filepath.Join(r.metaFile, "instance-1.json")); statErr != nil {
		t.Fatalf("instance metadata unexpectedly disappeared: %v", statErr)
	}
	if _, statErr := os.Stat(r.edgeFile()); !os.IsNotExist(statErr) {
		t.Fatalf("route file was mutated before edge readiness was verified: stat error = %v", statErr)
	}
}
