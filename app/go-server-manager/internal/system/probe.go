// Package system 采集机器设备状态。
package system

import (
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// Info 是机器设备状态快照。
type Info struct {
	OS            string   `json:"os"`
	Arch          string   `json:"arch"`
	Hostname      string   `json:"hostname"`
	Kernel        string   `json:"kernel,omitempty"`
	GoVersion     string   `json:"goVersion"`
	CPUs          int      `json:"cpus"`
	Load1         float64  `json:"load1,omitempty"`
	MemoryTotal   uint64   `json:"memoryTotal"`
	MemoryAvail   uint64   `json:"memoryAvailable"`
	DiskTotal     uint64   `json:"diskTotal"`
	DiskFree      uint64   `json:"diskFree"`
	UptimeSeconds uint64   `json:"uptimeSeconds"`
	Ports         []string `json:"ports,omitempty"`
	CollectedAt   string   `json:"collectedAt"`
}

// Collect 采集本机状态；失败项保持零值，不阻塞主流程。
func Collect() Info {
	hostname, _ := os.Hostname()
	info := Info{
		OS:          runtime.GOOS,
		Arch:        runtime.GOARCH,
		Hostname:    hostname,
		GoVersion:   runtime.Version(),
		CPUs:        runtime.NumCPU(),
		CollectedAt: time.Now().UTC().Format(time.RFC3339),
	}
	if out, err := exec.Command("uname", "-r").Output(); err == nil {
		info.Kernel = strings.TrimSpace(string(out))
	}
	info.Load1 = readLoad1()
	info.MemoryTotal, info.MemoryAvail = readMemory()
	info.DiskTotal, info.DiskFree = readDisk("/")
	info.UptimeSeconds = readUptime()
	info.Ports = readPorts()
	return info
}

func readLoad1() float64 {
	raw, err := os.ReadFile("/proc/loadavg")
	if err != nil {
		return 0
	}
	fields := strings.Fields(string(raw))
	if len(fields) == 0 {
		return 0
	}
	value, _ := strconv.ParseFloat(fields[0], 64)
	return value
}

func readMemory() (uint64, uint64) {
	raw, err := os.ReadFile("/proc/meminfo")
	if err != nil {
		return 0, 0
	}
	var total, available uint64
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		kb, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil {
			continue
		}
		switch fields[0] {
		case "MemTotal:":
			total = kb * 1024
		case "MemAvailable:":
			available = kb * 1024
		}
	}
	return total, available
}

func readDisk(path string) (uint64, uint64) {
	out, err := exec.Command("df", "-Pk", path).Output()
	if err != nil {
		return 0, 0
	}
	lines := strings.Split(strings.TrimSpace(string(out)), "\n")
	if len(lines) < 2 {
		return 0, 0
	}
	fields := strings.Fields(lines[len(lines)-1])
	if len(fields) < 4 {
		return 0, 0
	}
	total, _ := strconv.ParseUint(fields[1], 10, 64)
	free, _ := strconv.ParseUint(fields[3], 10, 64)
	return total * 1024, free * 1024
}

func readUptime() uint64 {
	raw, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return 0
	}
	fields := strings.Fields(string(raw))
	if len(fields) == 0 {
		return 0
	}
	value, _ := strconv.ParseFloat(fields[0], 64)
	if value < 0 {
		return 0
	}
	return uint64(value)
}

func readPorts() []string {
	out, err := exec.Command("ss", "-ltn").Output()
	if err != nil {
		return nil
	}
	var ports []string
	seen := map[string]bool{}
	for _, line := range strings.Split(string(out), "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 {
			continue
		}
		local := fields[3]
		idx := strings.LastIndex(local, ":")
		if idx < 0 {
			continue
		}
		port := local[idx+1:]
		if port == "" || seen[port] {
			continue
		}
		seen[port] = true
		ports = append(ports, port)
		if len(ports) >= 60 {
			break
		}
	}
	return ports
}
