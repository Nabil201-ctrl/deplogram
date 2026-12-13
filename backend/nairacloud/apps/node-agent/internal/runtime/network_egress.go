package runtime

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

func networkEgress(pid int) (*uint64, string) {
	if pid <= 0 {
		return nil, ""
	}
	proc := fmt.Sprintf("/proc/%d", pid)
	namespace, err := os.Readlink(proc + "/ns/net")
	if err != nil {
		return nil, ""
	}
	host, err := os.Readlink("/proc/self/ns/net")
	if err != nil || namespace == host {
		return nil, ""
	}
	data, err := os.ReadFile(proc + "/net/dev")
	if err != nil {
		return nil, ""
	}
	routes4, _ := os.ReadFile(proc + "/net/route")
	routes6, _ := os.ReadFile(proc + "/net/ipv6_route")
	uplinks := defaultRouteInterfaces(string(routes4), string(routes6))
	if current, err := os.Readlink(proc + "/ns/net"); err != nil || current != namespace {
		return nil, ""
	}
	bytes, ok := transmittedBytes(string(data), uplinks)
	if !ok {
		return nil, ""
	}
	return &bytes, fmt.Sprintf("%d:%s", pid, namespace)
}

func defaultRouteInterfaces(ipv4, ipv6 string) map[string]bool {
	uplinks := make(map[string]bool)
	for _, line := range strings.Split(ipv4, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 8 && fields[1] == "00000000" && fields[7] == "00000000" {
			flags, _ := strconv.ParseUint(fields[3], 16, 32)
			if flags&1 != 0 && fields[0] != "lo" {
				uplinks[fields[0]] = true
			}
		}
	}
	for _, line := range strings.Split(ipv6, "\n") {
		fields := strings.Fields(line)
		if len(fields) >= 10 && fields[0] == strings.Repeat("0", 32) && fields[1] == "00" {
			flags, _ := strconv.ParseUint(fields[8], 16, 32)
			if flags&1 != 0 && flags&0x200 == 0 && fields[9] != "lo" {
				uplinks[fields[9]] = true
			}
		}
	}
	return uplinks
}

func transmittedBytes(data string, uplinks map[string]bool) (uint64, bool) {
	var bytes uint64
	found := false
	for _, line := range strings.Split(data, "\n") {
		name, stats, ok := strings.Cut(line, ":")
		if !ok || !uplinks[strings.TrimSpace(name)] {
			continue
		}
		fields := strings.Fields(stats)
		if len(fields) < 16 {
			return 0, false
		}
		tx, err := strconv.ParseUint(fields[8], 10, 64)
		if err != nil || tx > ^uint64(0)-bytes {
			return 0, false
		}
		bytes += tx
		found = true
	}
	return bytes, found
}
