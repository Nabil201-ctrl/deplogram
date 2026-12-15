package runtime

import (
	"os/exec"
	"strings"
	"testing"
)

func TestIncusPreparedImageSelection(t *testing.T) {
	cases := []struct{ explicit, legacy, version, want string }{
		{"nc-prepared-2404", "images:ubuntu/24.04", "24.04", "nc-prepared-2404"},
		{"", "nairacloud/bootstrap:ubuntu-24.04", "24.04", "images:ubuntu/24.04"},
		{"", "local-ubuntu-22.04", "22.04", "local-ubuntu-22.04"},
		{"", "", "22.04", "images:ubuntu/22.04"},
	}
	for _, tc := range cases {
		if got := incusImageRef(tc.explicit, tc.legacy, tc.version); got != tc.want {
			t.Errorf("incusImageRef(%q,%q,%q) = %q, want %q", tc.explicit, tc.legacy, tc.version, got, tc.want)
		}
	}
}

func TestIncusBootstrapPackageFastPath(t *testing.T) {
	for _, tc := range []struct{ name, dpkg, want string }{
		{"ready", "printf 'install ok installed'", ""},
		{"missing package", `case "$3" in curl) return 1;; esac; printf 'install ok installed'`, "apt update -qq\napt install"},
		{"unconfigured package", "printf 'install ok unpacked'", "apt update -qq\napt install"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			// Mock both commands: no real package operations on the test host.
			script := "set -e\ndpkg-query() { " + tc.dpkg + "; }\n" + `apt-get() { printf 'apt %s\n' "$*"; }` + "\n" + incusBootstrapPackages
			output, err := exec.Command("bash", "-c", script).CombinedOutput()
			if err != nil {
				t.Fatalf("package bootstrap failed: %v (%s)", err, output)
			}
			if tc.want == "" && len(output) != 0 {
				t.Fatalf("prepared image invoked apt: %s", output)
			}
			if tc.want != "" && !strings.Contains(string(output), tc.want) {
				t.Fatalf("expected package installation, got %s", output)
			}
		})
	}
}
