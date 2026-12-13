package runtime

import (
	"archive/tar"
	"bytes"
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func writeWorkspaceTestArchive(output io.Writer, name, value string) error {
	archive := tar.NewWriter(output)
	if err := archive.WriteHeader(&tar.Header{Name: name, Mode: 0o600, Size: int64(len(value))}); err != nil {
		return err
	}
	if _, err := io.WriteString(archive, value); err != nil {
		return err
	}
	return archive.Close()
}

func TestWorkspaceStorageSurvivesFailedReplacementAndRetry(t *testing.T) {
	base := t.TempDir()
	captures := 0
	capture := func(w io.Writer) (bool, error) {
		captures++
		return true, writeWorkspaceTestArchive(w, "./uploads/report.pdf", "workspace contents")
	}
	ref := Ref{InstanceID: "guest-1"}
	replace := func() (Ref, error) { return ref, nil }
	restoreErr := errors.New("replacement mount unavailable")
	if _, err := replaceWithWorkspaceStorage(base, ref.InstanceID, 1<<20, capture, replace, func(io.Reader) error {
		return restoreErr
	}); !errors.Is(err, restoreErr) {
		t.Fatalf("restore error = %v", err)
	}
	archivePath := filepath.Join(base, "workspace-recovery", "guest-1.tar")
	if _, err := os.Stat(archivePath); err != nil {
		t.Fatal(err)
	}
	result, err := replaceWithWorkspaceStorage(base, ref.InstanceID, 1<<20, capture, replace, func(input io.Reader) error {
		reader := tar.NewReader(input)
		header, err := reader.Next()
		if err != nil {
			return err
		}
		data, err := io.ReadAll(reader)
		if err == nil && (header.Name != "./uploads/report.pdf" || string(data) != "workspace contents") {
			t.Fatalf("unexpected recovered file: %s %q", header.Name, data)
		}
		return err
	})
	if err != nil || result.InstanceID != ref.InstanceID || captures != 1 {
		t.Fatalf("retry result = %+v, captures = %d, error = %v", result, captures, err)
	}
	if _, err := os.Stat(archivePath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("archive after recovery: %v", err)
	}
}

func TestWorkspaceStorageAbortsReplacementOnUnsafeArchive(t *testing.T) {
	_, err := replaceWithWorkspaceStorage(t.TempDir(), "guest-1", 1<<20, func(w io.Writer) (bool, error) {
		return true, writeWorkspaceTestArchive(w, "../outside", "malformed")
	}, func() (Ref, error) {
		t.Fatal("replacement started before archive validation")
		return Ref{}, nil
	}, func(io.Reader) error { return nil })
	if err == nil || !strings.Contains(err.Error(), "invalid workspace archive path") {
		t.Fatalf("replacement error = %v", err)
	}
}

func TestWorkspaceStorageArchiveExtractsOnReplacement(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "workspace")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "stale"), []byte("old image data"), 0o600); err != nil {
		t.Fatal(err)
	}
	var archive bytes.Buffer
	if err := writeWorkspaceTestArchive(&archive, "./artifacts/release.tar.gz", "verified bytes"); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command("sh", "-ec", strings.ReplaceAll(extractWorkspaceArchive, workspaceStoragePath, dir))
	cmd.Stdin = &archive
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("restore failed: %v: %s", err, output)
	}
	data, err := os.ReadFile(filepath.Join(dir, "artifacts", "release.tar.gz"))
	if err != nil || string(data) != "verified bytes" {
		t.Fatalf("restored bytes = %q, err = %v", data, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "stale")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("old image data remains: %v", err)
	}
}

func TestWorkspaceStorageRetainsAnEmptyExistingWorkspace(t *testing.T) {
	restored := false
	_, err := replaceWithWorkspaceStorage(t.TempDir(), "guest-1", 1<<20, func(io.Writer) (bool, error) {
		return true, nil
	}, func() (Ref, error) {
		return Ref{InstanceID: "guest-1"}, nil
	}, func(input io.Reader) error {
		restored = true
		_, err := tar.NewReader(input).Next()
		if !errors.Is(err, io.EOF) {
			t.Fatalf("expected an empty recovery archive, got %v", err)
		}
		return nil
	})
	if err != nil || !restored {
		t.Fatalf("restored = %v, error = %v", restored, err)
	}
}

func TestWorkspaceStorageStopsOversizedArchives(t *testing.T) {
	_, err := replaceWithWorkspaceStorage(t.TempDir(), "guest-1", 8, func(output io.Writer) (bool, error) {
		_, err := io.WriteString(output, "exceeds archive limit")
		return true, err
	}, func() (Ref, error) {
		t.Fatal("replacement started after an oversized archive")
		return Ref{}, nil
	}, func(io.Reader) error { return nil })
	if err == nil || !strings.Contains(err.Error(), "exceeded its size limit") {
		t.Fatalf("replacement error = %v", err)
	}
}
