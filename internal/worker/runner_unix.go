//go:build unix

package worker

import (
	"errors"
	"os/exec"
	"syscall"
)

func configureCmdProcessGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		Setpgid: true,
	}
}

func killCmdProcessGroup(cmd *exec.Cmd) {
	if cmd != nil && cmd.Process != nil && cmd.Process.Pid > 0 {
		_ = syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
	}
}

func extractMaxRSSKB(cmd *exec.Cmd) int64 {
	if cmd == nil || cmd.ProcessState == nil {
		return 0
	}
	ru, ok := cmd.ProcessState.SysUsage().(*syscall.Rusage)
	if !ok || ru == nil {
		return 0
	}
	// On Linux, ru.Maxrss is reported in kilobytes.
	return ru.Maxrss
}

func extractCPUMs(cmd *exec.Cmd) int64 {
	if cmd == nil || cmd.ProcessState == nil {
		return 0
	}
	ru, ok := cmd.ProcessState.SysUsage().(*syscall.Rusage)
	if !ok || ru == nil {
		return 0
	}
	userMs := int64(ru.Utime.Sec)*1000 + int64(ru.Utime.Usec)/1000
	sysMs := int64(ru.Stime.Sec)*1000 + int64(ru.Stime.Usec)/1000
	return userMs + sysMs
}

func extractTermSignalKind(err error) string {
	var exitErr *exec.ExitError
	if !errors.As(err, &exitErr) || exitErr.ProcessState == nil {
		return ""
	}
	ws, ok := exitErr.Sys().(syscall.WaitStatus)
	if !ok || !ws.Signaled() {
		return ""
	}
	switch ws.Signal() {
	case syscall.SIGXCPU:
		return "sigxcpu"
	case syscall.SIGXFSZ:
		return "sigxfsz"
	case syscall.SIGKILL:
		return "sigkill"
	case syscall.SIGTERM:
		return "sigterm"
	case syscall.SIGABRT, syscall.SIGSEGV, syscall.SIGBUS:
		return "sigabort"
	default:
		return ""
	}
}
