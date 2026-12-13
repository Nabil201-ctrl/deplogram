package runtime

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"syscall"
	"time"
)

const workspaceStoragePath = "/opt/nairacloud/storage"

var workspaceStorageID = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]*$`)

type limitedWorkspaceWriter struct {
	output    io.Writer
	remaining int64
}

func (w *limitedWorkspaceWriter) Write(data []byte) (int, error) {
	if int64(len(data)) > w.remaining {
		return 0, fmt.Errorf("workspace archive exceeded its size limit")
	}
	n, err := w.output.Write(data)
	w.remaining -= int64(n)
	return n, err
}

// The recovery archive lives on the guest's compute node. A failed
// replacement retains it so a later retry can recover the same files.
func replaceWithWorkspaceStorage(base, id string, maxBytes int64, capture func(io.Writer) (bool, error), replace func() (Ref, error), restore func(io.Reader) error) (Ref, error) {
	if !workspaceStorageID.MatchString(id) {
		return Ref{}, fmt.Errorf("invalid workspace storage instance ID")
	}
	dir := filepath.Join(base, "workspace-recovery")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return Ref{}, err
	}
	lock, err := os.OpenFile(filepath.Join(dir, id+".lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return Ref{}, err
	}
	defer lock.Close()
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		return Ref{}, fmt.Errorf("workspace replacement already running: %w", err)
	}

	archive := filepath.Join(dir, id+".tar")
	if _, err := os.Stat(archive); errors.Is(err, os.ErrNotExist) {
		if err := captureWorkspaceStorage(dir, archive, maxBytes, capture); err != nil {
			return Ref{}, fmt.Errorf("preserve workspace storage: %w", err)
		}
	} else if err != nil {
		return Ref{}, err
	}

	ref, err := replace()
	if err != nil {
		return Ref{}, err
	}
	file, err := os.Open(archive)
	if errors.Is(err, os.ErrNotExist) {
		return ref, nil
	}
	if err != nil {
		return Ref{}, err
	}
	defer file.Close()
	if err := restore(file); err != nil {
		return Ref{}, fmt.Errorf("restore workspace storage: %w", err)
	}
	if err := os.Remove(archive); err != nil {
		return Ref{}, fmt.Errorf("remove recovered workspace archive: %w", err)
	}
	return ref, nil
}

func captureWorkspaceStorage(dir, archive string, maxBytes int64, capture func(io.Writer) (bool, error)) error {
	file, err := os.CreateTemp(dir, "capture-*.tar")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	existed, err := capture(&limitedWorkspaceWriter{output: file, remaining: maxBytes})
	if err != nil || !existed {
		return err
	}
	stat, err := file.Stat()
	if err != nil {
		return err
	}
	if stat.Size() == 0 {
		// Record an empty workspace when replacing an existing guest. The
		// replacement image may carry older files from a native backup.
		if err := tar.NewWriter(file).Close(); err != nil {
			return err
		}
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if err := validateWorkspaceArchive(file); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := os.Rename(file.Name(), archive); err != nil {
		return err
	}
	parent, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer parent.Close()
	return parent.Sync()
}

func validateWorkspaceArchive(file io.Reader) error {
	reader := tar.NewReader(file)
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		name := path.Clean(header.Name)
		if path.IsAbs(name) || name == ".." || strings.HasPrefix(name, "../") {
			return fmt.Errorf("invalid workspace archive path %q", header.Name)
		}
		switch header.Typeflag {
		case tar.TypeDir:
		case tar.TypeReg:
			if name == "." {
				return fmt.Errorf("invalid workspace archive file name")
			}
		default:
			return fmt.Errorf("unsupported workspace file type at %q", header.Name)
		}
		if _, err := io.Copy(io.Discard, reader); err != nil {
			return err
		}
	}
}

func workspaceCommand(stdin io.Reader, stdout io.Writer, command string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	defer cancel()
	process := exec.CommandContext(ctx, command, args...)
	var stderr bytes.Buffer
	process.Stdin, process.Stdout = stdin, stdout
	process.Stderr = &limitedWorkspaceWriter{output: &stderr, remaining: 8 << 10}
	if err := process.Run(); err != nil {
		return fmt.Errorf("%s: %w: %s", command, err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

func captureDockerWorkspace(name string, archive io.Writer) (bool, error) {
	var match bytes.Buffer
	if err := workspaceCommand(nil, &match, "docker", "container", "ls", "-a", "--filter", "name=^/"+name+"$", "--format", "{{.Names}}"); err != nil {
		return false, err
	}
	if strings.TrimSpace(match.String()) == "" {
		return false, nil
	}
	var state bytes.Buffer
	if err := workspaceCommand(nil, &state, "docker", "inspect", "-f", "{{.State.Status}}", name); err != nil {
		return false, err
	}
	running := strings.TrimSpace(state.String()) == "running"
	if running {
		if err := workspaceCommand(nil, io.Discard, "docker", "pause", name); err != nil {
			return false, err
		}
	}
	err := workspaceCommand(nil, archive, "docker", "cp", name+":"+workspaceStoragePath+"/.", "-")
	if running {
		unpauseErr := workspaceCommand(nil, io.Discard, "docker", "unpause", name)
		if unpauseErr != nil {
			return true, errors.Join(err, unpauseErr)
		}
	}
	if err != nil && strings.Contains(err.Error(), "Could not find the file "+workspaceStoragePath) {
		return true, nil
	}
	return true, err
}

func captureIncusWorkspace(name string, archive io.Writer) (bool, error) {
	var output bytes.Buffer
	if err := workspaceCommand(nil, &output, "incus", "list", name, "--format=json"); err != nil {
		return false, err
	}
	var instances []struct{ Name, Status string }
	if err := json.Unmarshal(output.Bytes(), &instances); err != nil {
		return false, err
	}
	for _, instance := range instances {
		if instance.Name != name {
			continue
		}
		stopped := instance.Status == "Stopped"
		if stopped {
			if err := workspaceCommand(nil, io.Discard, "incus", "start", name); err != nil {
				return false, err
			}
		}
		err := workspaceCommand(nil, archive, "incus", "exec", name, "--mode=non-interactive", "--", "sh", "-ec",
			"if [ -d "+workspaceStoragePath+" ]; then tar -C "+workspaceStoragePath+" -cf - .; fi")
		if stopped {
			stopErr := workspaceCommand(nil, io.Discard, "incus", "stop", "-f", name)
			return true, errors.Join(err, stopErr)
		}
		return true, err
	}
	return false, nil
}

const extractWorkspaceArchive = "umask 077; test ! -L /opt; test ! -L /opt/nairacloud; " +
	"rm -rf -- " + workspaceStoragePath + "; mkdir -p " + workspaceStoragePath +
	"; tar -C " + workspaceStoragePath + " --no-same-owner --no-same-permissions -xf -; sync"
