package runtime

import "testing"

func TestTransmittedBytes(t *testing.T) {
	tests := []struct {
		name string
		data string
		want uint64
		ok   bool
	}{
		{"sum non-loopback interfaces", "lo: 500 1 0 0 0 0 0 0 500 1 0 0 0 0 0 0\neth0: 4000 1 0 0 0 0 0 0 12 1 0 0 0 0 0 0\neth1: 2 1 0 0 0 0 0 0 15 1 0 0 0 0 0 0", 27, true},
		{"zero is measurable", "eth0: 42 1 0 0 0 0 0 0 0 1 0 0 0 0 0 0", 0, true},
		{"malformed sample", "eth0: 42 0", 0, false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, ok := transmittedBytes(test.data, map[string]bool{"eth0": true, "eth1": true})
			if got != test.want || ok != test.ok {
				t.Fatalf("transmittedBytes = (%d, %t), want (%d, %t)", got, ok, test.want, test.ok)
			}
		})
	}
}

func TestDefaultRouteInterfaces(t *testing.T) {
	ipv4 := "eth0 00000000 0100000A 0003 0 0 0 00000000\ndocker0 000011AC 00000000 0001 0 0 0 0000FFFF"
	ipv6 := "00000000000000000000000000000000 00 00000000000000000000000000000000 00 fe800000000000000000000000000001 00000001 00000000 00000000 00000003 eth1"
	got := defaultRouteInterfaces(ipv4, ipv6)
	if len(got) != 2 || !got["eth0"] || !got["eth1"] {
		t.Fatalf("defaultRouteInterfaces = %v, want eth0 and eth1", got)
	}
}
