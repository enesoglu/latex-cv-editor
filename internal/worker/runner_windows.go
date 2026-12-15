//go:build !unix

package worker

import "os/exec"

func configureCmdProcessGroup(_ *exec.Cmd) {}

func killCmdProcessGroup(cmd *exec.Cmd) {
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
}

func extractMaxRSSKB(_ *exec.Cmd) int64 {
	return 0
}

func extractCPUMs(_ *exec.Cmd) int64 {
	return 0
}

func extractTermSignalKind(_ error) string {
	return ""
}
