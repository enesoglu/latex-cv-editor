package api

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
)

// ResolveClientIP extracts the client IP from r.
// The configured header (default X-CV-Client-IP) is trusted ONLY when the direct
// TCP peer IP is loopback or matches trustedCIDRs.
func ResolveClientIP(r *http.Request, headerName string, trustedCIDRs []netip.Prefix) string {
	peerIP, ok := parseRemoteAddrIP(r.RemoteAddr)
	if !ok {
		return "unknown"
	}

	if headerName != "" && isTrustedPeer(peerIP, trustedCIDRs) {
		rawHdr := strings.TrimSpace(r.Header.Get(headerName))
		if rawHdr != "" {
			// Take first entry if a proxy ever concatenated values, and validate strictly as an IP.
			if idx := strings.IndexByte(rawHdr, ','); idx >= 0 {
				rawHdr = strings.TrimSpace(rawHdr[:idx])
			}
			if clientAddr, err := netip.ParseAddr(rawHdr); err == nil {
				return clientAddr.Unmap().String()
			}
		}
	}

	return peerIP.Unmap().String()
}

func parseRemoteAddrIP(remoteAddr string) (netip.Addr, bool) {
	host := strings.TrimSpace(remoteAddr)
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	addr, err := netip.ParseAddr(host)
	if err != nil {
		return netip.Addr{}, false
	}
	return addr.Unmap(), true
}

func isTrustedPeer(peer netip.Addr, trustedCIDRs []netip.Prefix) bool {
	if peer.IsLoopback() {
		return true
	}
	for _, prefix := range trustedCIDRs {
		if prefix.Contains(peer) {
			return true
		}
	}
	return false
}
